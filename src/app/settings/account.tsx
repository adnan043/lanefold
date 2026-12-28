import {useState} from 'react';
import {queryOptions, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '../nav';

import {useI18n, useT} from '../../i18n';
import {Avatar, Badge, Button, buttonClass, Icon, initials, LoadingBlock, Notice, Person, useConfirm, useToast} from '../../portal/ui';
import {useMe} from '../../portal/shared';
import {api, type ApiError, call} from '../api';
import {useWorkspace} from '../workspace';
import {useWriteCooldown} from '../write-cooldown';
import {blockerAction, blockerKey, type BlockerReason, canEndPlanNow, fillExportPages, hasMoreMembers, isCapped} from './account-logic';
import {SettingsPage, SettingsRow, SettingsSection} from './parts';

type Reason = BlockerReason;
type Preflight = {
  canDelete: boolean;
  blockers: {
    reason: Reason;
    /** Null only for paying_subscription of a plan bought for no workspace. */
    workspaceId: number | null;
    name: string;
    plan: string;
    archived: boolean;
    otherMembers: number;
    actions: string[];
    candidates: {userId: number; name: string | null}[];
    /** paid_workspace / paying_subscription: when the plan renews (the end of the paid period), or null when unknown. */
    planEndsAt?: string | null;
    /** workspace_has_guests: how many guests use its boards, and some of those boards (DATA-2). */
    guests?: number;
    boards?: {boardId: number; name: string}[];
    /** paying_subscription: the viewer's own subscription, cancelled in place at period end (REQ-2). */
    subscriptionId?: string | null;
  }[];
  summary: {
    removed: {
      memberships: number;
      inboxCards: number;
      emptyWorkspaces: number;
      /** Workspaces where you are the only member: deleted with the account, with everything in them (REQ-1). */
      workspaces?: {workspaceId: number; name: string; archived: boolean; plan: string; withContent: boolean; planEndsAt: string | null}[];
    };
    anonymised: {comments: number; cards: number};
    cap: number;
  };
};

/**
 * PRIV-4: the person's own data as a JSON download (`GET /site-api/account/export`, once an hour). PRIV-1: a list longer
 * than one page is completed here, page by page (`GET /account/export/more`), so the file holds everything.
 */
function ExportCard() {
  const t = useT();
  const toast = useToast();
  const download = useMutation({
    mutationFn: async () => {
      const data = await call<Record<string, unknown>>('GET', '/account/export');
      await fillExportPages(data, (list, before) =>
        call('GET', `/account/export/more?list=${encodeURIComponent(list)}&before=${encodeURIComponent(before)}`),
      );
      return data;
    },
    onSuccess: data => {
      const blob = new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'});
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lanefold-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(t('account.export.done'));
    },
    onError: error => toast.danger((error as ApiError).status === 429 ? t('account.export.limited') : (error as ApiError).message || t('errors.unknown')),
  });
  return (
    <SettingsSection title={t('account.dataTitle')}>
      <SettingsRow label={t('account.export.title')} description={t('account.export.description')}>
        <Button variant="secondary" icon="download" onClick={() => download.mutate()} pending={download.isPending} pendingLabel={t('account.export.pending')}>
          {t('account.export.button')}
        </Button>
      </SettingsRow>
    </SettingsSection>
  );
}

const preflightQuery = queryOptions({
  queryKey: ['account', 'delete-preflight'],
  queryFn: () => call<Preflight>('GET', '/account/delete-preflight'),
  staleTime: 0,
});

/** `/app/settings/account`: what stops the account from being deleted, what goes, and the way on to deleting it. */
export function Account() {
  const t = useT();
  const {formatNumber, formatDate, errorMessage} = useI18n();
  const {setCurrentId, workspaces} = useWorkspace();
  const viewer = useMe().data?.viewer;
  const check = useQuery(preflightQuery);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  // Which person's button is running ("workspaceId:userId"): only that one shows pending, the others are disabled.
  const [busy, setBusy] = useState<string | null>(null);
  const cooldown = useWriteCooldown();
  const transfer = useMutation({
    mutationFn: (v: {workspaceId: number; userId: number}) => call('POST', `/workspaces/${v.workspaceId}/transfer`, {userId: v.userId}),
    // 409 `limit_reached` is the owned-workspace cap, not the plan: said in the dialog, never as "See plans".
    meta: {planLimitToast: false},
  });
  const makeOwner = async (workspaceId: number, workspaceName: string, userId: number, name: string) => {
    setBusy(`${workspaceId}:${userId}`);
    try {
      const ok = await confirm({
        title: t('account.makeOwner.title', {name, workspace: workspaceName}),
        body: t('account.makeOwner.body', {name}),
        confirmLabel: t('account.makeOwner.confirm'),
        pendingLabel: t('account.makeOwner.pending'),
        action: async () => {
          try {
            await transfer.mutateAsync({workspaceId, userId});
          } catch (error) {
            throw new Error((error as ApiError).code === 'limit_reached' ? t('workspaceSettings.transfer.limit') : errorMessage(error));
          }
        },
      });
      if (!ok) return;
      toast.success(t('account.makeOwner.done', {name, workspace: workspaceName}));
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['workspaces']}),
        queryClient.invalidateQueries({queryKey: ['members']}),
        check.refetch(),
      ]);
    } finally {
      setBusy(null);
    }
  };
  // REQ-2: the sole member ends a paid plan now (no refund), then the preflight is read again.
  const endPlan = useMutation({
    mutationFn: (workspaceId: number) => call<{workspaceId: number; plan: string; ended: number}>('POST', `/workspaces/${workspaceId}/billing/end-now`),
  });
  const endPlanNow = async (workspaceId: number, workspaceName: string) => {
    setBusy(`end:${workspaceId}`);
    try {
      const ok = await confirm({
        title: t('account.endPlan.title', {workspace: workspaceName}),
        body: t('account.endPlan.body'),
        confirmLabel: t('account.action.endPlan'),
        pendingLabel: t('account.endPlan.pending'),
        action: async () => {
          try {
            await endPlan.mutateAsync(workspaceId);
          } catch (error) {
            cooldown.note(error);
            // Shown by the dialog, in words: 409 not_alone, 403, 404, 502/503.
            throw new Error(errorMessage(error));
          }
        },
      });
      if (!ok) return;
      toast.success(t('account.endPlan.done', {workspace: workspaceName}));
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['workspaces']}),
        queryClient.invalidateQueries({queryKey: ['billing']}),
        check.refetch(),
      ]);
    } finally {
      setBusy(null);
    }
  };
  // REQ-2: a plan they bought for a workspace they do not delete is cancelled at the end of the paid period (the
  // existing cancel route: the buyer may always cancel it), then the preflight is read again.
  const cancelPlan = useMutation({mutationFn: (subscriptionId: string) => api.memberships.cancel(subscriptionId, true)});
  const cancelSubscription = async (subscriptionId: string) => {
    setBusy(`sub:${subscriptionId}`);
    try {
      const ok = await confirm({
        title: t('billing.cancelTitle'),
        body: t('billing.cancelBody'),
        confirmLabel: t('billing.cancelConfirm'),
        pendingLabel: t('billing.cancelling'),
        action: async () => {
          try {
            await cancelPlan.mutateAsync(subscriptionId);
          } catch (error) {
            cooldown.note(error);
            throw new Error(errorMessage(error));
          }
        },
      });
      if (!ok) return;
      toast.success(t('billing.cancelled'));
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['memberships']}),
        queryClient.invalidateQueries({queryKey: ['billing']}),
        check.refetch(),
      ]);
    } finally {
      setBusy(null);
    }
  };
  const data = check.data;
  const day = (iso: string) => formatDate(iso, {dateStyle: 'medium'});
  const reasonText = (b: Preflight['blockers'][number]) => {
    switch (b.reason) {
      case 'last_workspace_owner':
        return t('account.reason.last_workspace_owner', {count: formatNumber(b.otherMembers)});
      case 'workspace_has_guests':
        return t('account.reason.workspace_has_guests', {count: formatNumber(b.guests ?? 0)});
      case 'paying_subscription':
        return b.planEndsAt ? t('account.reason.paying_subscription', {date: day(b.planEndsAt)}) : t('account.reason.paying_subscription_noDate');
      default:
        return b.planEndsAt ? t('account.reason.paid_workspace', {date: day(b.planEndsAt)}) : t('account.reason.paid_workspace_noDate');
    }
  };
  const count = (n: number, cap: number) => (isCapped(n, cap) ? t('account.capped', {count: formatNumber(cap)}) : formatNumber(n));

  return (
    <SettingsPage title={t('account.title')} description={t('account.description')}>
      {viewer?.state === 'user' && (
        <div className="lf-profile">
          <Avatar name={viewer.name ?? ''} size="lg" />
          <div className="lf-profile-text">
            <p className="lf-profile-name">
              <bdi>{viewer.name}</bdi>
            </p>
            <p className="lf-profile-meta">{t('account.workspacesCount', {count: formatNumber(workspaces?.length ?? 0)})}</p>
          </div>
          <a href="/dashboard/account" className={buttonClass({variant: 'secondary', size: 'sm'})}>
            <Icon name="user" size={16} />
            {t('account.profileLink')}
          </a>
        </div>
      )}
      <ExportCard />
      <SettingsSection title={t('settings.dangerZone')} tone="danger">
        <div className="lf-set-pad lf-acct-wrap">
          <div className="lf-set-row-text lf-acct-head">
            <span className="lf-set-row-label">{t('account.beforeTitle')}</span>
            <span className="lf-set-row-desc">{t('account.beforeDescription')}</span>
          </div>
          {check.isPending ? (
            <LoadingBlock rows={3} />
          ) : check.error || !data ? (
            <Notice
              tone="danger"
              action={
                <Button variant="secondary" icon="refresh" onClick={() => void check.refetch()} pending={check.isFetching} pendingLabel={t('account.checking')}>
                  {t('common.retry')}
                </Button>
              }
            >
              {check.error ? (check.error as ApiError).message : t('errors.unknown')}
            </Notice>
          ) : (
            <div className="lf-acct">
              {data.canDelete ? <Notice tone="success">{t('account.ready')}</Notice> : <Notice tone="warning">{t('account.blocked')}</Notice>}
              {data.blockers.length > 0 && (
                <ul className="lf-blockers" aria-label={t('account.blockersLabel')}>
                  {data.blockers.map(b => {
                    const action = blockerAction(b);
                    const wsId = b.workspaceId;
                    const name = b.name || t('account.subscriptionNoWorkspace');
                    return (
                      <li key={blockerKey(b)} className="lf-blocker">
                        <div className="lf-blocker-head">
                          <span className="lf-blocker-tile" aria-hidden="true">
                            {initials(name) || '?'}
                          </span>
                          <div className="lf-blocker-text">
                            <p className="lf-blocker-name">
                              <strong dir="auto">{name}</strong> {b.archived && <Badge tone="warning">{t('account.archived')}</Badge>}
                            </p>
                            <p className="muted">{reasonText(b)}</p>
                            {b.archived && action === 'restore' && <p className="muted">{t('account.archivedHint')}</p>}
                          </div>
                          {action === 'subscription' && b.subscriptionId && (
                            <div className="lf-blocker-actions">
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => void cancelSubscription(b.subscriptionId!)}
                                pending={busy === `sub:${b.subscriptionId}`}
                                pendingLabel={t('billing.cancelling')}
                                disabled={(busy !== null && busy !== `sub:${b.subscriptionId}`) || cooldown.blocked}>
                                {t('billing.cancelPlan')}
                              </Button>
                            </div>
                          )}
                          {(action === 'restore' || action === 'plan') && wsId !== null && (
                            <div className="lf-blocker-actions">
                              {canEndPlanNow(b) && (
                                <Button
                                  variant="danger"
                                  size="sm"
                                  onClick={() => void endPlanNow(wsId, b.name)}
                                  pending={busy === `end:${wsId}`}
                                  pendingLabel={t('account.endPlan.pending')}
                                  disabled={(busy !== null && busy !== `end:${wsId}`) || cooldown.blocked}>
                                  {t('account.action.endPlan')}
                                </Button>
                              )}
                              <Link
                                to={action === 'restore' ? '/settings/workspace' : '/settings/billing'}
                                onClick={() => setCurrentId(wsId)}
                                className={buttonClass({variant: 'secondary', size: 'sm'})}>
                                {t(action === 'restore' ? 'account.action.restore' : 'account.action.plan')}
                                <Icon name="arrow-right" size={14} />
                              </Link>
                            </div>
                          )}
                        </div>
                        {action === 'guests' && wsId !== null && (b.boards?.length ?? 0) > 0 && (
                          <div className="lf-blocker-people">
                            <p className="lf-blocker-label">{t('account.guestBoardsLabel')}</p>
                            <ul className="lf-candidates">
                              {b.boards!.map(k => (
                                <li key={k.boardId} className="lf-candidate">
                                  <Link
                                    to="/b/$boardId"
                                    params={{boardId: String(k.boardId)}}
                                    onClick={() => setCurrentId(wsId)}
                                    className={buttonClass({variant: 'secondary', size: 'sm'})}>
                                    <bdi>{k.name}</bdi>
                                    <Icon name="arrow-right" size={14} />
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {action === 'handover' && wsId !== null && (
                          <div className="lf-blocker-people">
                            {b.candidates.length > 0 && <p className="lf-blocker-label">{t('account.candidatesLabel')}</p>}
                            <ul className="lf-candidates">
                              {b.candidates.map(k => {
                                const name = k.name ?? t('workspaceSettings.transfer.unnamed');
                                const key = `${wsId}:${k.userId}`;
                                return (
                                  <li key={k.userId} className="lf-candidate">
                                    <Person name={name} />
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      icon="user"
                                      aria-label={t('account.action.makeOwner', {name})}
                                      onClick={() => void makeOwner(wsId, b.name, k.userId, name)}
                                      pending={busy === key}
                                      pendingLabel={t('account.makeOwner.pending')}
                                      disabled={(busy !== null && busy !== key) || cooldown.blocked}>
                                      {t('account.makeOwner.confirm')}
                                    </Button>
                                  </li>
                                );
                              })}
                            </ul>
                            {hasMoreMembers(b.otherMembers, b.candidates.length) && (
                              <Link to="/members" onClick={() => setCurrentId(wsId)}className={buttonClass({variant: 'ghost', size: 'sm'})}>
                                {t('account.action.transfer')}
                                <Icon name="arrow-right" size={14} />
                              </Link>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <div className="lf-acct-summary">
                <section className="lf-acct-panel" data-kind="removed">
                  <h4>
                    <span className="lf-acct-panel-icon" aria-hidden="true">
                      <Icon name="trash" size={16} />
                    </span>
                    {t('account.removed.heading')}
                  </h4>
                  <dl>
                    <div>
                      <dt><Icon name="users" size={16} />{t('account.removed.memberships')}</dt>
                      <dd>{count(data.summary.removed.memberships, data.summary.cap)}</dd>
                    </div>
                  </dl>
                  {(data.summary.removed.workspaces?.length ?? 0) > 0 && (
                    <ul className="lf-acct-gone" aria-label={t('account.removed.workspacesLabel')}>
                      {data.summary.removed.workspaces!.map(w => (
                        <li key={w.workspaceId}>
                          <Icon name="layers" size={16} />
                          <span>
                            <bdi>
                              {w.withContent ? t('account.removed.withContent', {name: w.name}) : t('account.removed.emptyWorkspace', {name: w.name})}
                            </bdi>
                            {w.planEndsAt && <span className="muted"> {t('account.removed.planEnds', {date: day(w.planEndsAt)})}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                <section className="lf-acct-panel" data-kind="kept">
                  <h4>
                    <span className="lf-acct-panel-icon" aria-hidden="true">
                      <Icon name="archive" size={16} />
                    </span>
                    {t('account.kept.heading')}
                  </h4>
                  <dl>
                    <div>
                      <dt><Icon name="reply" size={16} />{t('account.kept.comments')}</dt>
                      <dd>{count(data.summary.anonymised.comments, data.summary.cap)}</dd>
                    </div>
                    <div>
                      <dt><Icon name="layout-kanban" size={16} />{t('account.kept.cards')}</dt>
                      <dd>{count(data.summary.anonymised.cards, data.summary.cap)}</dd>
                    </div>
                  </dl>
                </section>
              </div>
              <div className="lf-acct-foot">
                <p id="account-delete-hint" className="muted">
                  <Icon name={data.canDelete ? 'lock' : 'info'} size={14} />
                  {data.canDelete ? t('account.deleteHint') : t('account.deleteBlockedHint')}
                </p>
                <div className="lf-acct-foot-actions">
                  <Button variant="secondary" icon="refresh" onClick={() => void check.refetch()} pending={check.isFetching} pendingLabel={t('account.checking')}>
                    {t('account.recheck')}
                  </Button>
                  {data.canDelete ? (
                    <a href="/dashboard/account?tab=danger" className={buttonClass({variant: 'danger'})} aria-describedby="account-delete-hint">
                      <Icon name="trash" size={16} />
                      {t('account.delete')}
                    </a>
                  ) : (
                    <Button variant="danger" icon="trash" disabled aria-describedby="account-delete-hint">
                      {t('account.delete')}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </SettingsSection>
    </SettingsPage>
  );
}
