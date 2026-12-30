import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {useT} from '../../i18n';
import {Icon, LoadingBlock, Notice, RadioCards, Select, useToast} from '../../portal/ui';
import {type ApiError, call} from '../api';
import {CalendarFeedCard} from './calendar-feed';
import {SettingsPage, SettingsRow, SettingsSection} from './parts';

type Mode = 'off' | 'digest' | 'immediate';
type State = {mode: Mode};
const key = ['notification-email'];

type Digest = {hour: number | null; timezone: string | null; emailOn: boolean};
const digestKey = ['morning-digest'];
/** The local hours a morning digest can be made at (the server's CHECK is the same range). */
const DIGEST_HOURS = [5, 6, 7, 8, 9, 10, 11, 12];
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
};

/** The morning digest: one summary a day (due today, overdue, unread mentions) in the bell, and by email when notification emails are on. Off unless chosen. */
function DigestCard() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({queryKey: digestKey, queryFn: () => call<Digest>('GET', '/morning-digest'), staleTime: 60_000});
  const save = useMutation({
    mutationFn: (hour: number | null) => call<Digest>('PATCH', '/morning-digest', {hour, timezone: browserZone()}),
    onSuccess: saved => {
      queryClient.setQueryData(digestKey, saved);
      toast.success(t('settings.saved'));
    },
    onError: () => undefined, // shown next to the field below
  });
  const data = query.data;
  const value = save.isPending ? save.variables ?? null : data?.hour ?? null;
  return (
    <SettingsSection title={t('digest.title')} description={t('digest.description')}>
      {query.isPending ? (
        <div className="lf-set-pad">
          <LoadingBlock rows={2} />
        </div>
      ) : query.error || !data ? (
        <div className="lf-set-pad">
          <Notice tone="danger">{query.error ? (query.error as ApiError).message : t('errors.unknown')}</Notice>
        </div>
      ) : (
        <>
          <SettingsRow label={t('digest.label')} description={t('digest.hint')} labelId="f-digest-hour-label" align="start">
            <Select
              id="f-digest-hour"
              aria-labelledby="f-digest-hour-label"
              value={value === null ? 'off' : String(value)}
              disabled={save.isPending}
              aria-busy={save.isPending}
              options={[{value: 'off', label: t('digest.off')}, ...DIGEST_HOURS.map(h => ({value: String(h), label: hourLabel(h)}))]}
              onChange={event => {
                const next = event.target.value;
                save.mutate(next === 'off' ? null : Number(next));
              }}
            />
          </SettingsRow>
          {save.isPending && (
            <p className="lf-set-foot" role="status">
              {t('notifEmail.saving')}
            </p>
          )}
          {save.isError && !save.isPending && (
            <div role="alert" className="lf-set-pad">
              <Notice tone="danger">{(save.error as ApiError).message || t('errors.unknown')}</Notice>
            </div>
          )}
          {value !== null && !data.emailOn && !save.isPending && (
            <p className="lf-set-foot">
              <Icon name="info" size={16} />
              {t('digest.emailOff')}
            </p>
          )}
        </>
      )}
    </SettingsSection>
  );
}

/** `/app/settings/notifications`: email me about @mentions and assignments. Off by default; the choice is this person's alone. */
export function NotificationSettings() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({queryKey: key, queryFn: () => call<State>('GET', '/notification-email'), staleTime: 60_000});
  const save = useMutation({
    mutationFn: (mode: Mode) => call<State>('PATCH', '/notification-email', {mode}),
    onSuccess: saved => {
      queryClient.setQueryData(key, saved);
      void queryClient.invalidateQueries({queryKey: digestKey}); // its `emailOn` follows this choice
      toast.success(t('settings.saved'));
    },
    onError: () => undefined, // shown next to the field below
  });
  const data = query.data;
  const mode = data ? (save.isPending ? (save.variables ?? data.mode) : data.mode) : 'off';
  return (
    <SettingsPage title={t('notif.title')} description={t('notifSettings.description')}>
      <SettingsSection title={t('notifSettings.email')} description={t('notifEmail.description')}>
        {query.isPending ? (
          <div className="lf-set-pad">
            <LoadingBlock rows={2} />
          </div>
        ) : query.error || !data ? (
          <div className="lf-set-pad">
            <Notice tone="danger">{query.error ? (query.error as ApiError).message : t('errors.unknown')}</Notice>
          </div>
        ) : (
          <>
            <div className="lf-set-pad lf-notif-modes" aria-busy={save.isPending || undefined}>
              <RadioCards
                legend={t('notifEmail.label')}
                name="notif-email"
                columns={3}
                value={mode}
                onChange={next => {
                  if (next !== mode) save.mutate(next);
                }}
                options={(
                  [
                    ['off', 'notifEmail.off', 'notifEmail.offHint'],
                    ['digest', 'notifEmail.digest', 'notifEmail.digestHint'],
                    ['immediate', 'notifEmail.immediateShort', 'notifEmail.immediateHint'],
                  ] as const
                ).map(([value, title, hint]) => ({value, title: t(title), description: t(hint), disabled: save.isPending}))}
              />
            </div>
            {save.isPending ? (
              <p className="lf-set-foot" role="status">
                {t('notifEmail.saving')}
              </p>
            ) : (
              <>
                <p className="lf-set-foot">
                  <Icon name="mail" size={16} />
                  {t('notifEmail.hint')}
                </p>
                {/* Flow emails (docs/product/features/flows-expansion.md) come one by one, whichever of the two is picked. */}
                <p className="lf-set-foot">
                  <Icon name="zap" size={16} />
                  {t('notifEmail.flowsHint')}
                </p>
              </>
            )}
            {save.isError && !save.isPending && (
              <div role="alert" className="lf-set-pad">
                <Notice tone="danger">{(save.error as ApiError).message || t('errors.unknown')}</Notice>
              </div>
            )}
          </>
        )}
      </SettingsSection>
      <DigestCard />
      <CalendarFeedCard />
    </SettingsPage>
  );
}
