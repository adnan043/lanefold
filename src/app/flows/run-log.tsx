import {useQuery} from '@tanstack/react-query';
import {createPortal} from 'react-dom';

import {useI18n} from '../../i18n';
import type {MessageKey} from '../../i18n/core';
import {Badge, Button, Drawer, EmptyState, ErrorNote, LoadingBlock} from '../../portal/ui';
import {Link} from '../nav';
import type {RunRow} from './logic';
import {flowRunsQuery} from './queries';

const TONE = {ok: 'success', skipped: 'neutral', failed: 'danger', limit: 'warning'} as const;
const REASONS = new Set(['conditions', 'budget', 'runs_spent', 'error', 'cap', 'scan_cap']);

/**
 * "Run log" of one flow: its last 50 runs (kept 30 days), newest first. A card the viewer cannot open now (moved to a
 * board they cannot see, or deleted) shows as "A card you can't open", never by name.
 */
export function RunLog({flow, onClose}: {flow: {id: number; name: string} | null; onClose: () => void}) {
  const {t, formatDateTime} = useI18n();
  const query = useQuery({...flowRunsQuery(flow?.id ?? 0), enabled: flow !== null});
  const rows = query.data;

  const cardOf = (row: RunRow) => {
    if (row.card) {
      const name = row.card.number ? `#${row.card.number} ${row.card.title}` : row.card.title;
      return (
        <Link to="/b/$boardId/c/$cardId" params={{boardId: String(row.card.boardId), cardId: String(row.card.id)}} onClick={onClose}>
          {name}
        </Link>
      );
    }
    return <span className="lf-settings-sub">{row.hasCard ? t('flows.log.hiddenCard') : t('flows.log.noCard')}</span>;
  };

  const body = (
    <Drawer
      open={flow !== null}
      onClose={onClose}
      title={t('flows.log.title')}
      description={flow ? t('flows.log.hint', {name: flow.name}) : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
      }>
      {query.isPending && <LoadingBlock rows={4} />}
      {query.error && (
        <>
          <ErrorNote error={query.error} title={t('states.loadError')} />
          <Button variant="secondary" icon="refresh" pending={query.isFetching} pendingLabel={t('common.loading')} onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </>
      )}
      {rows && rows.length === 0 && (
        <EmptyState icon="clock" title={t('flows.log.empty')}>
          {t('flows.log.emptyBody')}
        </EmptyState>
      )}
      {rows && rows.length > 0 && (
        <ul className="lf-flow-log">
          {rows.map(row => (
            <li key={row.id} className="lf-flow-log-row">
              <div className="lf-flow-log-head">
                <Badge tone={TONE[row.status]}>{t(`flows.log.status.${row.status}` as MessageKey)}</Badge>
                <time dateTime={row.createdAt} className="lf-settings-sub">
                  {formatDateTime(row.createdAt)}
                </time>
              </div>
              <div>{cardOf(row)}</div>
              <p className="lf-settings-sub">
                {row.reason && REASONS.has(row.reason) ? t(`flows.log.reason.${row.reason}` as MessageKey) : t('flows.log.actionsDone', {n: row.actionsDone})}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
  return typeof document === 'undefined' ? null : createPortal(body, document.body);
}
