import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useRef, useState} from 'react';

import {type MessageKey, useI18n, useT} from '../../i18n';
import {checkWebhookUrl} from '../../lib/webhook-url';
import {
  Badge,
  Button,
  buttonClass,
  Checkbox,
  Drawer,
  EmptyState,
  Field,
  Icon,
  LoadingBlock,
  Menu,
  Modal,
  Notice,
  Select,
  StatusBadge,
  Switch,
  type Tone,
  useConfirm,
  useToast,
} from '../../portal/ui';
import {ApiError, call} from '../api';
import {Link} from '../nav';
import {useWorkspace} from '../workspace';
import {billingQuery, upgradeOffered} from './billing-query';
import {SettingsPage, SettingsSection} from './parts';

/**
 * Settings › Webhooks (roadmap item 12, docs/product/features/webhooks.md): the workspace's outgoing webhooks, for
 * owners and admins, on the Pro and Team plans. Add or edit one in a drawer (address, description, boards, events);
 * the signing secret is shown ONCE (after add and after Rotate secret) in a dialog and lives only in this component's
 * state; the delivery log opens in a drawer with Redeliver. The server checks everything again.
 */

type Endpoint = {
  id: number;
  url: string;
  description: string;
  events: string[];
  boardId: number | null;
  boardName: string | null;
  enabled: boolean;
  disabledReason: string | null;
  failureCount: number;
  createdAt: string;
};
type HookList = {available: boolean; max: number; eventTypes: string[]; endpoints: Endpoint[]; boards: {id: number; name: string}[]};
type Delivery = {
  id: string;
  eventId: string;
  eventType: string;
  status: 'pending' | 'retrying' | 'delivered' | 'failed' | 'skipped';
  attempts: number;
  statusCode: number | null;
  error: string | null;
  durationMs: number | null;
  attemptedAt: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
};

const listKey = (workspaceId: number) => ['webhooks', workspaceId] as const;
const logKey = (workspaceId: number, hookId: number) => ['webhooks', workspaceId, 'log', hookId] as const;

const STATUS_TONES: Record<Delivery['status'], Tone> = {pending: 'neutral', retrying: 'warning', delivered: 'success', failed: 'danger', skipped: 'neutral'};
const KNOWN_ERRORS = new Set(['timeout', 'network', 'redirect', 'rejected', 'rate_limited', 'server_error', 'blocked_url', 'disabled', 'plan', 'card_gone', 'gone', 'bad_event', 'out_of_scope', 'abandoned']);

/** The example a receiver can copy (code, so it is not translated). */
const VERIFY_EXAMPLE = `import crypto from 'node:crypto';

// \`rawBody\` is the exact text received, before JSON.parse.
function verify(rawBody, headers, secret) {
  const ts = headers['lanefold-webhook-timestamp'];
  const sig = headers['lanefold-webhook-signature'] || '';
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // older than 5 minutes: refuse
  const want = 'v1=' + crypto.createHmac('sha256', secret).update(\`\${ts}.\${rawBody}\`).digest('hex');
  return sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}`;

export function WebhooksSettings() {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const {current, pending: loadingWorkspace} = useWorkspace();
  const workspaceId = current?.id ?? 0;
  const canManage = current !== null && (current.role === 'owner' || current.role === 'admin');
  const query = useQuery({queryKey: listKey(workspaceId), queryFn: () => call<HookList>('GET', `/workspaces/${workspaceId}/webhooks`), enabled: canManage && workspaceId > 0});
  const billing = useQuery({...billingQuery(workspaceId), enabled: canManage && query.data?.available === false});
  const [editing, setEditing] = useState<Endpoint | 'new' | null>(null);
  const [secret, setSecret] = useState<{secret: string; url: string} | null>(null);
  const [logFor, setLogFor] = useState<Endpoint | null>(null);
  const [toggling, setToggling] = useState<number | null>(null);

  const refresh = () => queryClient.invalidateQueries({queryKey: listKey(workspaceId)});
  const base = `/workspaces/${workspaceId}/webhooks`;

  const toggle = useMutation({
    mutationFn: (hook: Endpoint) => call<{endpoint: Endpoint}>('PATCH', `${base}/${hook.id}`, {enabled: !hook.enabled}),
    onMutate: hook => setToggling(hook.id),
    onSuccess: res => toast.success(res.endpoint.enabled ? t('webhooks.turnedOn') : t('webhooks.turnedOff')),
    onError: err => toast.danger(errorMessage(err)),
    onSettled: async () => {
      await refresh();
      setToggling(null);
    },
  });
  const test = useMutation({
    mutationFn: (hook: Endpoint) => call('POST', `${base}/${hook.id}/test`, {}),
    onSuccess: async (_res, hook) => {
      toast.success(t('webhooks.testSent'));
      await queryClient.invalidateQueries({queryKey: logKey(workspaceId, hook.id)});
    },
    onError: err => toast.danger(errorMessage(err)),
  });

  const rotate = (hook: Endpoint) =>
    void confirm({
      title: t('webhooks.rotateTitle'),
      body: t('webhooks.rotateBody'),
      confirmLabel: t('webhooks.rotate'),
      tone: 'primary',
      action: async () => {
        const res = await call<{secret: string}>('POST', `${base}/${hook.id}/rotate`, {});
        setSecret({secret: res.secret, url: hook.url});
      },
    });
  const remove = (hook: Endpoint) =>
    void confirm({
      title: t('webhooks.deleteTitle'),
      body: t('webhooks.deleteBody', {url: hook.url}),
      confirmLabel: t('webhooks.delete'),
      action: async () => {
        await call('DELETE', `${base}/${hook.id}`);
        await refresh();
        toast.success(t('webhooks.deleted'));
      },
    });

  const data = query.data;
  const atLimit = !!data && data.endpoints.length >= data.max;
  const addButton = data?.available && data.endpoints.length > 0 && (
    <Button icon="plus" onClick={() => setEditing('new')} disabled={atLimit}>
      {t('webhooks.add')}
    </Button>
  );
  const eventLabel = (type: string) => t(`webhooks.event.${type}` as MessageKey);

  return (
    <SettingsPage title={t('webhooks.title')} description={t('webhooks.description')} actions={addButton || undefined}>
      {loadingWorkspace || (canManage && query.isPending) ? (
        <LoadingBlock rows={4} />
      ) : !current ? null : !canManage ? (
        <Notice tone="info">{t('webhooks.adminOnly')}</Notice>
      ) : query.isError || !data ? (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" icon="refresh" onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          }>
          {query.error ? errorMessage(query.error) : t('errors.unknown')}
        </Notice>
      ) : !data.available && data.endpoints.length === 0 ? (
        <div className="lf-audit-locked">
          <div className="lf-audit-offer">
            <span className="lf-audit-lock" aria-hidden="true">
              <Icon name="lock" size={20} />
            </span>
            <h3>{t('webhooks.planTitle')}</h3>
            <p>{t('webhooks.planBody')}</p>
            {upgradeOffered(billing.data) && (
              <Link to="/settings/billing" className={buttonClass()}>
                {t('webhooks.seePlans')}
              </Link>
            )}
          </div>
        </div>
      ) : data.endpoints.length === 0 ? (
        <EmptyState
          icon="zap"
          title={t('webhooks.emptyTitle')}
          action={
            <Button icon="plus" onClick={() => setEditing('new')}>
              {t('webhooks.add')}
            </Button>
          }>
          {t('webhooks.emptyBody')}
        </EmptyState>
      ) : (
        <>
          {!data.available && <Notice tone="warning">{t('webhooks.paused')}</Notice>}
          {data.available && atLimit && <Notice tone="info">{t('webhooks.atLimit', {max: data.max})}</Notice>}
          <SettingsSection description={t('webhooks.privateNote')}>
            <ul className="lf-hooks-list">
              {data.endpoints.map(hook => (
                <li key={hook.id} className="lf-hooks-row">
                  <div className="lf-hooks-main">
                    <p className="lf-hooks-url" dir="ltr">
                      {hook.url}
                    </p>
                    {hook.description && <p className="lf-hooks-desc">{hook.description}</p>}
                    <p className="lf-hooks-meta">
                      {t('webhooks.boardLabel', {board: hook.boardName ?? t('webhooks.allBoards')})}
                      {' · '}
                      {t('webhooks.eventsLabel', {list: hook.events.map(eventLabel).join(', ')})}
                    </p>
                    {hook.disabledReason === 'failing' && <p className="lf-hooks-warn">{t('webhooks.failingHint', {count: hook.failureCount})}</p>}
                  </div>
                  <div className="lf-hooks-actions">
                    {hook.disabledReason === 'failing' && !hook.enabled ? (
                      <Badge tone="danger" icon="warning">
                        {t('webhooks.status.failing')}
                      </Badge>
                    ) : null}
                    <Switch
                      label={hook.enabled ? t('webhooks.status.on') : t('webhooks.status.off')}
                      checked={hook.enabled}
                      disabled={!data.available}
                      pending={toggling === hook.id}
                      onChange={() => toggle.mutate(hook)}
                    />
                    <Button variant="secondary" size="sm" icon="list" onClick={() => setLogFor(hook)}>
                      {t('webhooks.log.title')}
                    </Button>
                    <Menu
                      label={t('webhooks.actionsFor', {url: hook.url})}
                      items={[
                        {label: t('webhooks.edit'), icon: 'pencil', onSelect: () => setEditing(hook), disabled: !data.available},
                        {label: t('webhooks.test'), icon: 'send', onSelect: () => test.mutate(hook), disabled: !data.available || !hook.enabled || test.isPending},
                        {label: t('webhooks.rotate'), icon: 'key', onSelect: () => rotate(hook), disabled: !data.available},
                        'separator',
                        {label: t('webhooks.delete'), icon: 'trash', danger: true, onSelect: () => remove(hook)},
                      ]}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </SettingsSection>
        </>
      )}

      {canManage && data && (
        <SettingsSection title={t('webhooks.verify.title')} description={t('webhooks.verify.body')}>
          <div className="lf-set-pad lf-hooks-help">
            <pre className="lf-hooks-code" dir="ltr">
              <code>{VERIFY_EXAMPLE}</code>
            </pre>
            <p className="lf-set-row-desc">{t('webhooks.verify.retries')}</p>
          </div>
        </SettingsSection>
      )}

      {data && editing !== null && (
        <EndpointDrawer
          key={editing === 'new' ? 'new' : editing.id}
          base={base}
          endpoint={editing === 'new' ? null : editing}
          data={data}
          onClose={() => setEditing(null)}
          onSaved={async (created, url) => {
            setEditing(null);
            await refresh();
            if (created) setSecret({secret: created, url});
            else toast.success(t('webhooks.saved'));
          }}
        />
      )}
      <SecretDialog value={secret} onClose={() => setSecret(null)} />
      {logFor && <DeliveryLog workspaceId={workspaceId} hook={logFor} base={base} onClose={() => setLogFor(null)} eventLabel={eventLabel} />}
    </SettingsPage>
  );
}

/* ------------------------------------------------------------------ add / edit */

function EndpointDrawer({
  base,
  endpoint,
  data,
  onClose,
  onSaved,
}: {
  base: string;
  endpoint: Endpoint | null;
  data: HookList;
  onClose: () => void;
  onSaved: (secret: string | null, url: string) => Promise<void>;
}) {
  const t = useT();
  const {errorMessage, fieldErrors} = useI18n();
  const [url, setUrl] = useState(endpoint?.url ?? '');
  const [description, setDescription] = useState(endpoint?.description ?? '');
  const [boardId, setBoardId] = useState(endpoint?.boardId ? String(endpoint.boardId) : '');
  const [events, setEvents] = useState<string[]>(endpoint?.events ?? data.eventTypes);
  const [enabled, setEnabled] = useState(endpoint?.enabled ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const urlRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLInputElement>(null);
  const eventsRef = useRef<HTMLFieldSetElement>(null);

  // The same rules as the server (lib/webhook-url.ts), in the person's language.
  const validate = () => {
    const out: Record<string, string> = {};
    const checked = checkWebhookUrl(url);
    if (!checked.ok) out.url = t(`errors.webhook_url_${checked.code}` as MessageKey);
    if (events.length === 0) out.events = t('errors.webhook_events');
    return out;
  };
  const focusFirst = (found: Record<string, string>) => {
    if (found.url) urlRef.current?.focus();
    else if (found.description) descRef.current?.focus();
    else if (found.events) eventsRef.current?.querySelector('input')?.focus();
  };

  const save = useMutation({
    mutationFn: () => {
      const body = {url: url.trim(), description: description.trim(), events, boardId: boardId ? Number(boardId) : null, ...(endpoint ? {enabled} : {})};
      return endpoint
        ? call<{endpoint: Endpoint}>('PATCH', `${base}/${endpoint.id}`, body).then(res => ({secret: null as string | null, url: res.endpoint.url}))
        : call<{endpoint: Endpoint; secret: string}>('POST', base, body).then(res => ({secret: res.secret as string | null, url: res.endpoint.url}));
    },
    onSuccess: res => onSaved(res.secret, res.url),
    onError: err => {
      const found = fieldErrors(err);
      setErrors(found);
      focusFirst(found);
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (save.isPending) return;
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) return focusFirst(found);
    save.mutate();
  };
  const formError = save.error && !Object.keys(errors).length ? errorMessage(save.error) : null;

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={endpoint ? t('webhooks.form.editTitle') : t('webhooks.form.addTitle')}
      description={t('webhooks.form.body')}
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel={t('common.saving')}>
            {endpoint ? t('webhooks.form.save') : t('webhooks.add')}
          </Button>
        </>
      }>
      <div className="form-stack">
        {formError && (
          <div role="alert">
            <Notice tone="danger">{formError}</Notice>
          </div>
        )}
        <Field id="f-hook-url" label={t('webhooks.form.url')} hint={t('webhooks.form.urlHint')} error={errors.url}>
          <input
            ref={urlRef}
            type="url"
            inputMode="url"
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            maxLength={2048}
            value={url}
            onChange={event => setUrl(event.target.value)}
          />
        </Field>
        <Field id="f-hook-desc" label={t('webhooks.form.description')} hint={t('webhooks.form.descriptionHint')} error={errors.description} optional>
          <input ref={descRef} type="text" maxLength={200} value={description} onChange={event => setDescription(event.target.value)} />
        </Field>
        <Field id="f-hook-board" label={t('webhooks.form.board')}>
          <Select
            value={boardId}
            onChange={event => setBoardId(event.target.value)}
            options={[{value: '', label: t('webhooks.allBoards')}, ...data.boards.map(board => ({value: String(board.id), label: board.name}))]}
          />
        </Field>
        <fieldset
          ref={eventsRef}
          className="lf-hooks-events"
          aria-invalid={errors.events ? true : undefined}
          aria-describedby={errors.events ? 'f-hook-events-error' : undefined}>
          <legend>{t('webhooks.form.events')}</legend>
          {data.eventTypes.map(type => (
            <Checkbox
              key={type}
              label={t(`webhooks.event.${type}` as MessageKey)}
              description={type === 'card.updated' ? t('webhooks.form.updatedHint') : undefined}
              checked={events.includes(type)}
              onChange={on => setEvents(list => (on ? data.eventTypes.filter(x => x === type || list.includes(x)) : list.filter(x => x !== type)))}
            />
          ))}
          {errors.events && (
            <p className="field-error" id="f-hook-events-error" role="alert">
              {errors.events}
            </p>
          )}
        </fieldset>
        {endpoint && <Checkbox label={t('webhooks.form.enabled')} description={t('webhooks.form.enabledHint')} checked={enabled} onChange={setEnabled} />}
        <p className="lf-set-row-desc">{t('webhooks.privateNote')}</p>
      </div>
    </Drawer>
  );
}

/* ------------------------------------------------------------------ the secret, once */

function SecretDialog({value, onClose}: {value: {secret: string; url: string} | null; onClose: () => void}) {
  const t = useT();
  const toast = useToast();
  const field = useRef<HTMLInputElement>(null);
  const copy = async () => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value.secret);
      toast.success(t('webhooks.secret.copied'));
    } catch {
      field.current?.focus();
      field.current?.select();
    }
  };
  return (
    <Modal
      open={value !== null}
      onClose={onClose}
      title={t('webhooks.secret.title')}
      description={value?.url}
      footer={<Button onClick={onClose}>{t('webhooks.secret.done')}</Button>}>
      {value && (
        <div className="form-stack">
          <Notice tone="warning">{t('webhooks.secret.body')}</Notice>
          <div className="lf-cal-link">
            <Field id="f-hook-secret" label={t('webhooks.secret.label')}>
              <input ref={field} readOnly value={value.secret} dir="ltr" onFocus={event => event.currentTarget.select()} />
            </Field>
            <Button variant="secondary" icon="copy" onClick={() => void copy()}>
              {t('webhooks.secret.copy')}
            </Button>
          </div>
          <p className="lf-set-row-desc">{t('webhooks.verify.body')}</p>
          <p className="lf-set-row-desc">{t('webhooks.secret.siteSecret')}</p>
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ delivery log */

function DeliveryLog({
  workspaceId,
  hook,
  base,
  onClose,
  eventLabel,
}: {
  workspaceId: number;
  hook: Endpoint;
  base: string;
  onClose: () => void;
  eventLabel: (type: string) => string;
}) {
  const t = useT();
  const {errorMessage, formatDateTime, formatRelative} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const log = useQuery({queryKey: logKey(workspaceId, hook.id), queryFn: () => call<{items: Delivery[]}>('GET', `${base}/${hook.id}/deliveries`)});
  const [busy, setBusy] = useState<string | null>(null);
  const redeliver = useMutation({
    mutationFn: (id: string) => call('POST', `${base}/${hook.id}/deliveries/${id}/redeliver`, {}),
    onMutate: id => setBusy(id),
    onSuccess: () => toast.success(t('webhooks.log.redelivered')),
    onError: err => toast.danger(errorMessage(err)),
    onSettled: async () => {
      await queryClient.invalidateQueries({queryKey: logKey(workspaceId, hook.id)});
      setBusy(null);
    },
  });
  const items = log.data?.items ?? [];
  const result = (row: Delivery) =>
    [
      row.statusCode !== null ? `HTTP ${row.statusCode}` : '',
      row.error ? t(`webhooks.log.error.${KNOWN_ERRORS.has(row.error) ? row.error : 'other'}` as MessageKey) : '',
      row.durationMs !== null && row.status !== 'skipped' ? t('webhooks.log.duration', {ms: row.durationMs}) : '',
      row.attempts > 1 ? t('webhooks.log.tries', {count: row.attempts}) : '',
      row.nextAttemptAt ? t('webhooks.log.nextTry', {time: formatRelative(row.nextAttemptAt)}) : '',
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <Drawer
      open
      onClose={onClose}
      title={t('webhooks.log.title')}
      description={t('webhooks.log.description', {count: 50, url: hook.url})}
      footer={
        <>
          <Button variant="secondary" icon="refresh" onClick={() => void log.refetch()} pending={log.isFetching && !log.isPending} pendingLabel={t('common.loading')}>
            {t('webhooks.log.refresh')}
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }>
      {log.isPending ? (
        <LoadingBlock rows={4} />
      ) : log.isError ? (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" icon="refresh" onClick={() => void log.refetch()}>
              {t('common.retry')}
            </Button>
          }>
          {errorMessage(log.error as ApiError)}
        </Notice>
      ) : items.length === 0 ? (
        <EmptyState icon="send" title={t('webhooks.log.empty')} />
      ) : (
        <ol className="lf-hooks-log">
          {items.map(row => (
            <li key={row.id} className="lf-hooks-log-row">
              <div className="lf-hooks-log-head">
                <strong>{eventLabel(row.eventType)}</strong>
                <StatusBadge tone={STATUS_TONES[row.status]}>{t(`webhooks.log.status.${row.status}` as MessageKey)}</StatusBadge>
              </div>
              <p className="lf-hooks-log-detail">{result(row)}</p>
              <div className="lf-hooks-log-foot">
                <time className="muted" dateTime={row.attemptedAt ?? row.createdAt}>
                  {formatDateTime(row.attemptedAt ?? row.createdAt)}
                </time>
                {(row.status === 'delivered' || row.status === 'failed' || row.status === 'skipped') && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="refresh"
                    disabled={!hook.enabled || (busy !== null && busy !== row.id)}
                    pending={busy === row.id}
                    pendingLabel={t('common.loading')}
                    onClick={() => redeliver.mutate(row.id)}>
                    {t('webhooks.log.redeliver')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Drawer>
  );
}
