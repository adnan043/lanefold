import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Button, Field, Icon, LoadingBlock, Notice, useConfirm, useToast} from '../../portal/ui';
import {type ApiError, call} from '../api';
import {SettingsRow, SettingsSection} from './parts';

/** What `GET /calendar-feed` answers: never the link (the server keeps only its hash). */
type FeedState = {on: boolean; createdAt: string | null; lastUsedAt: string | null};
type Created = FeedState & {url: string; reset: boolean};
const key = ['calendar-feed'];

/**
 * Settings › Notifications › Calendar feed (roadmap item 13, docs/product/features/ical-feed.md): a private link a
 * calendar app subscribes to, showing the cards assigned to me that have a due date. Off by default. The link comes
 * back ONCE, from turn on / reset, and lives only in this component's state; afterwards the section says it is on,
 * with Reset (a new link, the old one stops at once) and Turn off.
 */
export function CalendarFeedCard() {
  const t = useT();
  const {errorMessage, formatDate} = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const field = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState('');
  const query = useQuery({queryKey: key, queryFn: () => call<FeedState>('GET', '/calendar-feed'), staleTime: 60_000});

  const create = useMutation({
    mutationFn: () => call<Created>('POST', '/calendar-feed', {}),
    onSuccess: res => {
      setUrl(res.url);
      queryClient.setQueryData<FeedState>(key, {on: res.on, createdAt: res.createdAt, lastUsedAt: res.lastUsedAt});
    },
    onError: () => undefined, // shown under the buttons
  });
  const remove = useMutation({
    mutationFn: () => call<FeedState>('DELETE', '/calendar-feed'),
    onSuccess: res => {
      setUrl('');
      queryClient.setQueryData<FeedState>(key, res);
      toast.success(t('calFeed.turnedOff'));
    },
  });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(t('share.copied'));
    } catch {
      field.current?.focus();
      field.current?.select();
    }
  };

  const data = query.data;
  const busy = create.isPending || remove.isPending;
  const status = !data?.on
    ? t('calFeed.offHint')
    : [
        data.createdAt ? t('calFeed.onSince', {date: formatDate(data.createdAt)}) : '',
        data.lastUsedAt ? t('calFeed.lastUsed', {date: formatDate(data.lastUsedAt)}) : t('calFeed.neverUsed'),
      ]
        .filter(Boolean)
        .join(' ');

  return (
    <SettingsSection title={t('calFeed.title')} description={t('calFeed.description')}>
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
          <SettingsRow label={t('calFeed.status')} description={status} align="start">
            {data.on ? (
              <>
                <Button
                  variant="secondary"
                  icon="refresh"
                  disabled={busy}
                  onClick={() =>
                    void confirm({
                      title: t('calFeed.resetTitle'),
                      body: t('calFeed.resetBody'),
                      confirmLabel: t('calFeed.reset'),
                      action: () => create.mutateAsync(),
                    })
                  }>
                  {t('calFeed.reset')}
                </Button>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() =>
                    void confirm({
                      title: t('calFeed.turnOffTitle'),
                      body: t('calFeed.turnOffBody'),
                      confirmLabel: t('calFeed.turnOff'),
                      tone: 'danger',
                      action: () => remove.mutateAsync(),
                    })
                  }>
                  {t('calFeed.turnOff')}
                </Button>
              </>
            ) : (
              <Button icon="calendar" pending={create.isPending} pendingLabel={t('calFeed.turningOn')} onClick={() => create.mutate()}>
                {t('calFeed.turnOn')}
              </Button>
            )}
          </SettingsRow>
          {create.isError && !create.isPending && !data.on && (
            <div role="alert" className="lf-set-pad">
              <Notice tone="danger">{errorMessage(create.error as ApiError)}</Notice>
            </div>
          )}
          {url ? (
            <div className="lf-set-pad lf-cal-feed">
              <div className="lf-cal-link">
                <Field id="f-cal-feed-link" label={t('calFeed.linkLabel')}>
                  <input ref={field} readOnly value={url} dir="ltr" onFocus={event => event.currentTarget.select()} />
                </Field>
                <Button variant="secondary" icon="copy" onClick={() => void copy()}>
                  {t('share.copy')}
                </Button>
              </div>
              <Notice tone="warning">{t('calFeed.once')}</Notice>
              <div className="lf-cal-steps">
                <p className="lf-set-row-label">{t('calFeed.howTo')}</p>
                <ul>
                  <li>{t('calFeed.google')}</li>
                  <li>{t('calFeed.apple')}</li>
                  <li>{t('calFeed.outlook')}</li>
                </ul>
                <p className="lf-set-row-desc">{t('calFeed.refresh')}</p>
              </div>
            </div>
          ) : (
            data.on && (
              <p className="lf-set-foot">
                <Icon name="info" size={16} />
                {t('calFeed.notShownAgain')}
              </p>
            )
          )}
        </>
      )}
    </SettingsSection>
  );
}
