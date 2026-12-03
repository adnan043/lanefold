import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';

import {api, ApiError, read} from '../api';
import {formatBytes, PlanBadge, planLabel, TestModeBadge} from '../billing-shared';
import {
  type BillingAlert,
  billingAlertEmailQuery,
  billingAlertsQuery,
  billingSettingsQuery,
  type MyWorkspace,
  myWorkspacesQuery,
  type PlanInfo,
  workspaceBillingQuery,
} from '../queries';
import {when} from '../shared';
import {
  Avatar,
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  Icon,
  LoadingBlock,
  Notice,
  PageHeader,
  ProgressBar,
  RadioCards,
  Switch,
  useConfirm,
  useForm,
  useToast,
  useCooldown,
} from '../ui';

type Checkout = {choose: true; gateways: {slug: string; name: string}[]} | {choose: false; redirectUrl: string};

const many = (n: number | null, what: string) => (n === null ? `unlimited ${what}` : `${n.toLocaleString('en-US')} ${what}`);
const planSummary = (plan: PlanInfo) =>
  `${many(plan.maxMembers, 'members')}, ${many(plan.maxBoards, 'boards')}, ${formatBytes(plan.maxFileBytes)} files, ${many(plan.flowRunsPerMonth, 'automation runs a month')}${plan.auditLog ? ', audit log' : ''}`;

/** `/dashboard/billing`: the billing mode (site owners) and the plan of each workspace you own or administer. */
export function Billing() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const settings = useQuery(billingSettingsQuery);
  const mine = useQuery(myWorkspacesQuery);
  const [upgrading, setUpgrading] = useState<MyWorkspace | null>(null);

  const setMode = useMutation({
    mutationFn: (billingMode: 'PAID' | 'FREE_FOR_ALL') =>
      read(
        api.billing.settings.$put({
          json: {billingMode, graceDays: settings.data!.graceDays},
        })
      ),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['billing']}),
  });
  const paid = settings.data?.billingMode === 'PAID';
  const payments = settings.data?.payments;

  const askMode = (next: boolean) =>
    void confirm({
      title: next ? 'Switch to paid plans?' : 'Make every feature free for everyone?',
      body: next
        ? `Plan limits apply again. Workspaces over their plan get ${settings.data?.graceDays ?? 14} days, then become read-only until they upgrade or shrink. Nothing is deleted.`
        : 'Every feature unlocks, plan limits stop applying (only safety caps remain) and the pricing and upgrade screens are hidden. Nothing is deleted.',
      confirmLabel: next ? 'Switch to paid' : 'Make it free for all',
      pendingLabel: 'Switching…',
      action: () => setMode.mutateAsync(next ? 'PAID' : 'FREE_FOR_ALL'),
    }).then(ok => ok && toast.success(next ? 'Plans are on.' : 'Everything is free for all.'));

  const workspaces = mine.data?.workspaces;

  return (
    <div className="app-page screen-billing">
      <PageHeader
        title="Billing"
        description="Plans per workspace. Payments are sandbox only until a live payment gateway is connected."
        actions={<TestModeBadge mode={payments?.mode ?? 'test'} />}
      />

      {payments && !payments.ready && (
        <Notice tone="warning" title="Payments are not set up yet">
          The payment account cannot take a payment. Create the sandbox prices <code>pro-monthly</code> and <code>team-monthly</code> from the editor,
          then try again.
        </Notice>
      )}
      {settings.error && <ErrorNote error={settings.error} />}
      {setMode.error && <ErrorNote error={setMode.error} />}

      <AlertsCard />

      <Card
        title="Billing mode"
        description="Applies to the whole site."
        actions={settings.data && <Badge tone={paid ? 'success' : 'neutral'}>{paid ? 'Paid plans on' : 'Free for all'}</Badge>}>
        {settings.isPending ? (
          <LoadingBlock rows={2} />
        ) : settings.data ? (
          <Switch
            label="Paid plans"
            description={
              paid
                ? `Plan limits apply. Workspaces over their plan get ${settings.data.graceDays} days, then become read-only until they upgrade. Changing the number of grace days also moves the grace periods already running.`
                : 'Every feature is free for everyone and plan limits are not enforced.'
            }
            checked={paid}
            pending={setMode.isPending}
            onChange={askMode}
          />
        ) : null}
      </Card>

      <Card
        title="Your workspaces"
        description="Workspaces you own or administer. Changing a plan opens a test checkout."
        actions={workspaces && workspaces.length > 0 && <span className="muted billing-count">{workspaces.length} total</span>}
        flush>
        {mine.isPending ? (
          <div className="billing-pad">
            <LoadingBlock rows={3} />
          </div>
        ) : mine.error ? (
          <div className="billing-pad">
            <ErrorNote error={mine.error} />
          </div>
        ) : !workspaces?.length ? (
          <EmptyState icon="layout-kanban" title="No workspaces yet">
            Workspaces you own or administer show here with their plan.
          </EmptyState>
        ) : (
          <ul className="billing-list" aria-label="Your workspaces">
            {workspaces.map(row => (
              <li key={row.id} className="billing-row">
                <Avatar name={row.name} size="md" />
                <div className="billing-row-main">
                  <p className="billing-row-title">
                    <span>{row.name}</span>
                    <PlanBadge plan={row.plan} />
                  </p>
                  <p className="billing-row-meta">
                    <span>
                      <Icon name="users" size={14} />
                      {row.memberCount} {row.memberCount === 1 ? 'member' : 'members'}
                    </span>
                    <span>
                      <Icon name="database" size={14} />
                      {formatBytes(row.storageUsedBytes)} used
                    </span>
                    {row.graceUntil ? (
                      <span className="billing-row-over">
                        <Icon name="warning" size={14} />
                        Over limit until {when(row.graceUntil)}
                      </span>
                    ) : (
                      <span className="billing-row-ok">
                        <Icon name="check-circle" size={14} />
                        Within limits
                      </span>
                    )}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="zap"
                  aria-label={`Change plan for ${row.name}`}
                  disabled={!paid}
                  title={paid ? undefined : 'Turn on paid plans to change a plan'}
                  onClick={() => setUpgrading(row)}>
                  Change plan
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <PlanDrawer workspace={upgrading} onClose={() => setUpgrading(null)} />
    </div>
  );
}

const ALERT_TEXT: Record<BillingAlert['kind'], {title: string; body: (a: BillingAlert) => string}> = {
  refund_ambiguous: {
    title: 'A refund needs you',
    body: a =>
      `A full refund arrived for workspace #${a.workspaceId ?? '?'} (${a.priceKey ?? 'a plan'}, checkout ${a.checkoutId ?? '?'}), but the workspace has more than one running subscription of that plan, so none was cancelled. In the dashboard's Payments, cancel the subscription that was refunded, then mark this resolved.`,
  },
  workspace_missing: {
    title: 'A payment arrived for a deleted workspace',
    body: a =>
      `Subscription ${a.subscriptionId ?? '?'} (${a.priceKey ?? 'a plan'}) was paid for workspace #${a.workspaceId ?? '?'}, which no longer exists, so nothing was applied. In the dashboard's Payments, cancel the subscription and refund the buyer, then mark this resolved.`,
  },
  other: {title: 'A billing event needs you', body: () => 'Check the payments in the dashboard, then mark this resolved.'},
};

/** REQ-8: money events that need a person (a refund nothing could be matched to, a payment for a deleted workspace). */
function AlertsCard() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const alerts = useQuery(billingAlertsQuery);
  const [busyId, setBusyId] = useState<number | null>(null);
  const resolve = useMutation({
    mutationFn: (id: number) => read(api.billing.alerts[':id'].resolve.$post({param: {id: String(id)}})),
    onMutate: id => setBusyId(id),
    onSuccess: () => toast.success('Marked resolved.'),
    onSettled: async () => {
      // Resolved elsewhere meanwhile (404) or here: the list is read again either way.
      await queryClient.invalidateQueries({queryKey: ['billing', 'alerts']});
      setBusyId(null);
    },
  });
  const rows = alerts.data?.alerts;
  return (
    <Card
      title="Billing alerts"
      description="Payments that need a person. Each new one is also emailed to the address below, when you set one."
      actions={rows && rows.length > 0 && <Badge tone="danger">{alerts.data?.more ? `${rows.length}+ open` : `${rows.length} open`}</Badge>}>
      {alerts.isPending ? (
        <LoadingBlock rows={2} />
      ) : alerts.error ? (
        <ErrorNote error={alerts.error} />
      ) : !rows?.length ? (
        <p className="muted">Nothing needs you. A refund that matches several subscriptions, or a payment for a deleted workspace, shows here.</p>
      ) : (
        <div className="form-stack">
          {rows.map(alert => {
            const text = ALERT_TEXT[alert.kind] ?? ALERT_TEXT.other;
            return (
              <Notice
                key={alert.id}
                tone="warning"
                title={text.title}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="check"
                    pending={busyId === alert.id}
                    pendingLabel="Resolving…"
                    disabled={busyId !== null && busyId !== alert.id}
                    onClick={() => resolve.mutate(alert.id)}>
                    Mark resolved
                  </Button>
                }>
                {text.body(alert)} <span className="muted">Since {when(alert.createdAt)}.</span>
                {alert.emailProblem && <span className="muted"> {EMAIL_PROBLEM_TEXT[alert.emailProblem] ?? EMAIL_PROBLEM_TEXT.other}</span>}
              </Notice>
            );
          })}
        </div>
      )}
      {resolve.error && <ErrorNote error={resolve.error} title="Could not mark it resolved" />}
      <AlertEmailForm />
    </Card>
  );
}

/** Why an alert's email did not go, in plain words (never the platform's codes). */
const EMAIL_PROBLEM_TEXT: Record<string, string> = {
  not_set_up: 'Not emailed: set up email on this app\'s Plugins tab.',
  no_emails: 'Not emailed: add emails on the Plugins page.',
  domain_not_verified: 'Not emailed: finish verifying the sending domain on the Plugins page.',
  paused: 'Not emailed: sending is paused for the account (the dashboard says why).',
  trial_recipient: 'Not emailed: during the free trial only your own team can be emailed.',
  daily_limit: 'Not emailed: today\'s sending limit was reached.',
  other: 'Not emailed.',
};

/** REQ-8: the address new billing alerts are emailed to (the owner's own sign-in has no address). */
function AlertEmailForm() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const saved = useQuery(billingAlertEmailQuery);
  const form = useForm({email: ''}, {email: [rules.email(), rules.maxLength(254)]});
  const loaded = saved.data?.email;
  // Fill the field once the saved address arrives (and again after a save).
  useEffect(() => {
    if (loaded !== undefined) form.reset({email: loaded});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);
  const save = useMutation({
    mutationFn: (email: string) => read<{email: string}>(api.billing['alert-email'].$put({json: {email}})),
    onSuccess: data => {
      queryClient.setQueryData(billingAlertEmailQuery.queryKey, data);
      toast.success(data.email ? 'Billing alerts will be emailed there.' : 'Billing alerts will not be emailed.');
    },
    onError: err => {
      form.noteError(err);
      if (err instanceof ApiError) form.setServerErrors(err.fields);
    },
  });
  return (
    <form className="form-stack billing-alert-email" noValidate onSubmit={form.submit(values => save.mutate(values.email.trim()))}>
      {saved.error ? (
        <ErrorNote error={saved.error} />
      ) : (
        <Field
          id="f-email"
          label="Email new alerts to"
          optional
          hint="Yours or your team's address. Leave it empty to only see alerts here."
          error={form.error('email')}>
          <input {...form.field('email')} type="email" autoComplete="email" inputMode="email" placeholder="billing@example.com" disabled={saved.isPending} />
        </Field>
      )}
      <div className="form-actions">
        <Button type="submit" variant="secondary" icon="mail" pending={save.isPending} pendingLabel="Saving…" disabled={saved.isPending || !!saved.error || form.blocked}>
          Save address
        </Button>
      </div>
    </form>
  );
}

/** Pick a bigger plan and go to the (sandbox) checkout. */
function PlanDrawer({workspace, onClose}: {workspace: MyWorkspace | null; onClose: () => void}) {
  const billing = useQuery({
    ...workspaceBillingQuery(workspace?.id ?? 0),
    enabled: workspace !== null,
  });
  const [picked, setPicked] = useState<string>('');
  const [gateways, setGateways] = useState<{slug: string; name: string}[] | null>(null);
  const [gateway, setGateway] = useState('');

  const data = billing.data;
  const current = data?.plans.find(plan => plan.plan === data.workspace.plan);
  // REQ-8: the server says whether a bigger plan can be bought now; when it cannot, nothing is offered.
  const options =
    data?.upgradeAvailable === false ? [] : (data?.plans ?? []).filter(plan => plan.purchasable && (!current || plan.rank > current.rank));
  const selected = picked || options[0]?.plan || '';

  const cooldown = useCooldown();
  const start = useMutation({
    mutationFn: () =>
      read<Checkout>(
        api.workspaces[':id'].billing.checkout.$post({
          param: {id: String(workspace!.id)},
          json: {plan: selected, gateway: gateway || undefined},
        })
      ),
    onSuccess: result => {
      if (result.choose) {
        setGateways(result.gateways);
        setGateway(result.gateways[0]?.slug ?? '');
      } else window.location.assign(result.redirectUrl);
    },
    onError: err => cooldown.note(err),
  });

  const close = () => {
    if (start.isPending) return;
    setPicked('');
    setGateways(null);
    setGateway('');
    start.reset();
    onClose();
  };
  const fieldError = start.error instanceof ApiError ? Object.values(start.error.fields)[0] : undefined;

  return (
    <Drawer
      open={workspace !== null}
      onClose={close}
      dismissible={!start.isPending}
      title={workspace ? `Change plan: ${workspace.name}` : 'Change plan'}
      description="You pay on the next screen. In test mode no real money moves."
      onSubmit={event => {
        event.preventDefault();
        if (selected) start.mutate();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={start.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!selected || billing.isPending || cooldown.blocked}
            pending={start.isPending}
            pendingLabel="Opening checkout…">
            {gateways ? 'Continue' : 'Go to checkout'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <TestModeBadge mode={data?.payments?.mode ?? 'test'} />
        {billing.isPending && <LoadingBlock rows={2} />}
        {billing.error && <ErrorNote error={billing.error} />}
        {data && !data.canManage && <Notice tone="info">Only owners and admins of this workspace can change its plan.</Notice>}
        {data && data.canManage && options.length === 0 && (
          <Notice tone="info" title={`No bigger plan can be bought for ${data.workspace.name} right now.`}>
            {planLabel(data.workspace.plan)} is its plan. A bigger plan shows here once it has a price the payment account can take.
          </Notice>
        )}
        {data && data.canManage && options.length > 0 && (
          <RadioCards
            legend="Plan"
            name="plan"
            columns={1}
            value={selected}
            onChange={setPicked}
            options={options.map(plan => ({
              value: plan.plan,
              title: planLabel(plan.plan),
              description: planSummary(plan),
            }))}
          />
        )}
        {data && (
          <div>
            <p className="muted">
              Now: {planLabel(data.workspace.plan)},{' '}
              {data.entitlements.unlimited.members ? `${data.entitlements.usage.members} members` : `${data.entitlements.usage.members} of ${data.entitlements.limits.maxMembers} members`},{' '}
              {data.entitlements.unlimited.boards ? `${data.entitlements.usage.boards} open boards` : `${data.entitlements.usage.boards} of ${data.entitlements.limits.maxBoards} open boards`},{' '}
              {data.entitlements.limits.flowRunsPerMonth === null
                ? `${data.entitlements.usage.flowRuns} automation runs this month`
                : `${data.entitlements.usage.flowRuns} of ${data.entitlements.limits.flowRunsPerMonth} automation runs this month`}
              .
            </p>
            {!data.entitlements.unlimited.boards && (
              <ProgressBar label="Open boards" value={data.entitlements.usage.boards} max={Math.max(1, data.entitlements.limits.maxBoards)} />
            )}
          </div>
        )}
        {gateways && (
          <RadioCards
            legend="Pay with"
            name="gateway"
            columns={1}
            value={gateway}
            onChange={setGateway}
            options={gateways.map(way => ({
              value: way.slug,
              title: way.name,
            }))}
          />
        )}
        {start.error && <ErrorNote error={start.error} title={fieldError ? undefined : 'Could not open checkout'} />}
      </div>
    </Drawer>
  );
}
