import {useQuery} from '@tanstack/react-query';

import {useT} from '../../../i18n';
import {Avatar, Button, Icon, Notice} from '../../../portal/ui';
import {todayISO} from '../../../portal/ui/date';
import {call, type LaneT} from '../../api';
import type {BoardFilter} from '../filter-logic';
import {heatLevel, heatMax, shownLanes, splitEstimate, type WorkloadData, type WorkloadTotals} from './workload-logic';
import workloadCss from './workload.css?url';
import {loadStyles} from '../../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(workloadCss);

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A list's colour dot, through the CSSOM (the CSP blocks style="" attributes). */
const tint = (color: string | null | undefined) => (el: HTMLElement | null) => { if (el && color && HEX.test(color)) el.style.setProperty('--dot', color); };

function useEstimate() {
  const t = useT();
  return (minutes: number) => {
    const est = splitEstimate(minutes);
    if (minutes <= 0) return t('views.wl.noEstimate');
    if (est.hours > 0 && est.minutes > 0) return t('views.wl.est', {hours: est.hours, minutes: est.minutes});
    return est.hours > 0 ? t('views.wl.estHours', {hours: est.hours}) : t('views.wl.estMinutes', {minutes: est.minutes});
  };
}

type RowProps = {name: string; row: WorkloadTotals; laneIds: number[]; max: number; unassigned?: boolean; onShow: () => void; showLabel: string};

function HeatRow({name, row, laneIds, max, unassigned, onShow, showLabel}: RowProps) {
  const estimate = useEstimate();
  const counts = new Map(row.lanes.map(l => [l.laneId, l.count]));
  return (
    <tr>
      <th scope="row" className="lf-hm-who">
        <button type="button" className="lf-hm-person" data-none={unassigned ? '' : undefined} onClick={onShow} aria-label={showLabel}>
          {unassigned ? <span className="lf-hm-empty" aria-hidden="true" /> : <Avatar name={name} size="sm" />}
          <span dir="auto">{name}</span>
        </button>
      </th>
      {laneIds.map(id => {
        const n = counts.get(id) ?? 0;
        return (
          <td key={id} className="lf-hm-cell" data-level={heatLevel(n, max)}>
            {n > 0 ? n : <span aria-hidden="true">·</span>}
          </td>
        );
      })}
      <td className="lf-hm-n lf-hm-open">{row.open}</td>
      <td className="lf-hm-n" data-tone={row.overdue > 0 ? 'bad' : 'zero'}>{row.overdue}</td>
      <td className="lf-hm-n" data-tone={row.dueSoon > 0 ? 'warn' : 'zero'}>{row.dueSoon}</td>
      <td className="lf-hm-n lf-hm-est" data-tone={row.estimateMinutes > 0 ? undefined : 'zero'}>{estimate(row.estimateMinutes)}</td>
    </tr>
  );
}

type Props = {
  boardId: number;
  rev: string;
  /** The board's lists as the Board view holds them: their colour, limit and card count (the over-limit note). */
  boardLanes: LaneT[];
  onShowPerson: (userId: number) => void;
  onFilter: (filter: BoardFilter) => void;
  onBack: () => void;
};

/**
 * Workload of the board as a heat map: one row per person with open cards (busiest first), then "Unassigned"; one column
 * per list that has open cards, darker for more. The numbers come from ONE server aggregate (`GET /boards/:id/workload`),
 * so they count every card of the board, not only the loaded ones. It reloads whenever the board's revision moves.
 * A name filters the Board view to that person's cards.
 */
export function WorkloadView({boardId, rev, boardLanes, onShowPerson, onFilter, onBack}: Props) {
  const t = useT();
  const today = todayISO();
  const query = useQuery({
    queryKey: ['board-workload', boardId, rev, today],
    queryFn: () => call<WorkloadData>('GET', `/boards/${boardId}/workload?today=${today}`),
    gcTime: 60_000,
    placeholderData: previous => previous,
  });
  const data = query.data;
  const head = (
    <div className="lf-vhead">
      <div className="lf-vhead-text">
        <h2 className="lf-vhead-h">{t('views.workload')}</h2>
        <p className="lf-vhead-sub">{t('views.wl.hint')}</p>
      </div>
      <Button size="sm" variant="secondary" icon="arrow-left" onClick={onBack}>{t('views.db.backToBoard')}</Button>
    </div>
  );

  if (query.isError && !data) {
    return (
      <div className="lf-wl lf-sheet">
        {head}
        <Notice tone="danger" action={<Button size="sm" variant="secondary" pending={query.isFetching} pendingLabel={t('common.loading')} onClick={() => void query.refetch()}>{t('common.retry')}</Button>}>
          {t('views.wl.error')}
        </Notice>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="lf-wl lf-sheet">
        {head}
        <p className="lf-vw-note" role="status">{t('common.loading')}</p>
      </div>
    );
  }

  const empty = data.people.length === 0 && !data.unassigned;
  const lanes = shownLanes(data);
  const laneIds = lanes.map(l => l.id);
  const meta = new Map(boardLanes.map(l => [l.id, l]));
  const max = heatMax(data);
  const overLimit = boardLanes.filter(l => !l.archived && l.wipLimit !== null && l.cardCount > l.wipLimit);
  const least = data.people.length >= 2 && !data.truncated ? data.people.at(-1) : undefined;
  const unassignedOpen = data.unassigned?.open ?? 0;

  return (
    <div className="lf-wl lf-sheet" aria-busy={query.isFetching}>
      {head}
      {query.isError && <Notice tone="warning">{t('views.wl.error')}</Notice>}
      {empty ? (
        <p className="lf-vw-note">{t('views.wl.empty')}</p>
      ) : (
        <>
          <div className="lf-hm-legend" aria-hidden="true">
            <span>{t('views.wl.fewer')}</span>
            <i data-level="1" /><i data-level="2" /><i data-level="3" /><i data-level="4" />
            <span>{t('views.wl.more')}</span>
          </div>
          <section className="lf-hm-card" aria-label={t('views.wl.label')}>
            <table className="lf-hm">
              <caption className="lf-hm-caption">{t('views.wl.caption')}</caption>
              <thead>
                <tr>
                  <th scope="col" className="lf-hm-who">{t('views.wl.person')}</th>
                  {lanes.map(l => {
                    const lane = meta.get(l.id);
                    const over = !!lane && lane.wipLimit !== null && lane.cardCount > lane.wipLimit;
                    return (
                      <th key={l.id} scope="col" className="lf-hm-lane" data-over={over ? '' : undefined}>
                        <span className="lf-hm-lane-in">
                          <i className="lf-hm-dot" data-colored={lane?.colorHex ? '' : undefined} ref={tint(lane?.colorHex)} aria-hidden="true" />
                          <span dir="auto" title={l.name}>{l.name}</span>
                          {over && lane && <span className="lf-hm-limit">{lane.cardCount}/{lane.wipLimit}</span>}
                        </span>
                      </th>
                    );
                  })}
                  <th scope="col" className="lf-hm-n">{t('views.wl.open')}</th>
                  <th scope="col" className="lf-hm-n">{t('views.wl.overdue')}</th>
                  <th scope="col" className="lf-hm-n">{t('views.wl.dueSoon')}</th>
                  <th scope="col" className="lf-hm-n">{t('views.wl.estimate')}</th>
                </tr>
              </thead>
              <tbody>
                {data.people.map(p => (
                  <HeatRow key={p.id} name={p.name} row={p} laneIds={laneIds} max={max} onShow={() => onShowPerson(p.id)} showLabel={t('views.wl.show', {name: p.name})} />
                ))}
                {data.unassigned && (
                  <HeatRow
                    key="none"
                    name={t('views.wl.unassigned')}
                    row={data.unassigned}
                    laneIds={laneIds}
                    max={max}
                    unassigned
                    onShow={() => onFilter({noMembers: true, status: 'incomplete', match: 'all'})}
                    showLabel={t('views.db.showCards', {label: t('views.wl.unassigned')})}
                  />
                )}
              </tbody>
            </table>
          </section>
          {lanes.length < data.lanes.length && <p className="lf-vw-note">{t('views.wl.hiddenLists')}</p>}
          {(overLimit.length > 0 || unassignedOpen > 0 || least) && (
            <ul className="lf-hm-notes">
              {overLimit.map(l => (
                <li key={l.id} className="lf-hm-note" data-tone="bad">
                  <Icon name="alert" size={16} />
                  <span>{t('views.db.overLimitNote', {list: l.name, count: l.cardCount, limit: l.wipLimit ?? 0})}</span>
                </li>
              ))}
              {unassignedOpen > 0 && (
                <li className="lf-hm-note">
                  <Icon name="info" size={16} />
                  <span>
                    {t('views.wl.unassignedNote', {count: unassignedOpen})}{' '}
                    <button type="button" className="lf-hm-notelink" onClick={() => onFilter({noMembers: true, status: 'incomplete', match: 'all'})}>
                      {t('views.wl.showUnassigned')}
                    </button>
                  </span>
                </li>
              )}
              {least && (
                <li className="lf-hm-note" data-tone="good">
                  <Icon name="check-circle" size={16} />
                  <span>{t('views.wl.leastNote', {name: least.name, count: least.open})}</span>
                </li>
              )}
            </ul>
          )}
        </>
      )}
      {data.truncated && <p className="lf-vw-note">{t('views.wl.truncated', {count: data.people.length})}</p>}
    </div>
  );
}
