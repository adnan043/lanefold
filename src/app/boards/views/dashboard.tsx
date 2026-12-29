import {useMemo} from 'react';

import {useI18n, useT} from '../../../i18n';
import {Avatar, Button, Icon, Notice} from '../../../portal/ui';
import {addDays, todayISO} from '../../../portal/ui/date';
import type {BoardData, CardT} from '../../api';
import type {BoardActions} from '../actions';
import type {BoardFilter} from '../filter-logic';
import {ATTENTION_SHOWN, barPct, dashboardStats, donePercent, PEOPLE_SHOWN, type AttentionCard, type DashboardStats} from './dashboard-logic';
import {FlowSection} from './flow';
import {LoadMoreBar, useFirstPages} from './use-lanes-loaded';

/** Bar sizes and list colours are set through the CSSOM (the CSP blocks style="" attributes). */
const widthPct = (pct: number) => (el: HTMLElement | null) => { if (el) el.style.inlineSize = `${pct}%`; };
const heightPct = (pct: number, color: string | null) => (el: HTMLElement | null) => {
  if (!el) return;
  el.style.blockSize = `${pct}%`;
  if (color) el.style.setProperty('--bar', color);
  else el.style.removeProperty('--bar');
};

/** Filters the dashboard's links apply to the Board view (the filter banner shows them and clears them). */
const FILTERS = {
  attention: {dues: ['overdue', 'week'], status: 'incomplete', match: 'all'},
  overdue: {dues: ['overdue']},
  soon: {dues: ['week'], status: 'incomplete', match: 'all'},
  unassigned: {noMembers: true, status: 'incomplete', match: 'all'},
} satisfies Record<string, BoardFilter>;

type Props = {
  data: BoardData;
  actions: BoardActions;
  onOpenCard: (card: CardT) => void;
  onFilter: (filter: BoardFilter) => void;
  onBack: () => void;
};

/** One line of the summary: a label and its number; a number with cards behind it links to them on the board. */
function SumRow({label, value, tone, onShow}: {label: string; value: number; tone?: 'bad' | 'warn' | 'good'; onShow?: () => void}) {
  const t = useT();
  return (
    <div className="lf-ds-row">
      <dt>{label}</dt>
      <dd data-tone={value > 0 ? tone : undefined}>
        {onShow && value > 0 ? (
          <button type="button" className="lf-ds-num" onClick={onShow} aria-label={t('views.db.showCards', {label: `${label} ${value}`})}>
            {value}
            <Icon name="chevron-right" size={14} />
          </button>
        ) : (
          <span className="lf-ds-num">{value}</span>
        )}
      </dd>
    </div>
  );
}

function Summary({stats, onFilter}: {stats: DashboardStats; onFilter: (f: BoardFilter) => void}) {
  const t = useT();
  return (
    <section className="lf-dpanel lf-ds-sum" aria-labelledby="lf-ds-open">
      <h3 id="lf-ds-open" className="lf-ds-big">
        <span className="lf-ds-bignum">{stats.open}</span>
        <span className="lf-ds-bigcap">{t('views.db.openHeadline')}</span>
      </h3>
      <dl className="lf-ds-list">
        <div className="lf-ds-row">
          <dt>{t('views.db.done')}</dt>
          <dd data-tone={stats.done > 0 ? 'good' : undefined}>
            <span className="lf-ds-num">{stats.done}</span>
            <span className="lf-ds-pct">{donePercent(stats)}%</span>
          </dd>
        </div>
        <SumRow label={t('views.db.overdue')} value={stats.overdue} tone="bad" onShow={() => onFilter(FILTERS.overdue)} />
        <SumRow label={t('views.db.dueSoon')} value={stats.dueSoon} tone="warn" onShow={() => onFilter(FILTERS.soon)} />
        <SumRow label={t('views.db.unassigned')} value={stats.unassigned.open} onShow={() => onFilter(FILTERS.unassigned)} />
        <SumRow label={t('views.db.overLimit')} value={stats.overLimit.length} tone="bad" />
      </dl>
    </section>
  );
}

function AttentionRow({item, onOpen}: {item: AttentionCard; onOpen: (card: CardT) => void}) {
  const t = useT();
  const {formatDate} = useI18n();
  const today = todayISO();
  const date = formatDate(`${item.day}T00:00:00Z`, {month: 'short', day: 'numeric', timeZone: 'UTC'});
  const chip = item.late
    ? date
    : item.day === today
      ? t('views.db.today')
      : item.day === addDays(today, 1)
        ? t('views.db.tomorrow')
        : formatDate(`${item.day}T00:00:00Z`, {weekday: 'short', timeZone: 'UTC'});
  const who = item.card.members?.[0]?.name ?? t('views.db.unassigned');
  return (
    <li>
      <button type="button" className="lf-att" onClick={() => onOpen(item.card)}>
        <span className="lf-att-chip" data-tone={item.late ? 'bad' : 'warn'} title={item.late ? t('views.db.lateOn', {date}) : t('views.db.dueOn', {date})}>
          <span className="lf-db-sr">{item.late ? t('views.db.lateOn', {date}) : t('views.db.dueOn', {date})}</span>
          <span aria-hidden="true">{chip}</span>
        </span>
        <span className="lf-att-text">
          <span className="lf-att-title" dir="auto">{item.card.title}</span>
          <span className="lf-att-meta" dir="auto">{item.laneName} · {who}</span>
        </span>
      </button>
    </li>
  );
}

function Attention({stats, onOpen, onFilter}: {stats: DashboardStats; onOpen: (card: CardT) => void; onFilter: (f: BoardFilter) => void}) {
  const t = useT();
  const count = stats.attention.length;
  return (
    <section className="lf-dpanel" aria-labelledby="lf-att-h">
      <div className="lf-dpanel-head">
        <h3 id="lf-att-h" className="lf-dpanel-h">{t('views.db.attention')}</h3>
        {count > 0 && <span className="lf-att-count">{count}</span>}
      </div>
      {count === 0 ? (
        <p className="lf-dpanel-note">{t('views.db.attentionNone')}</p>
      ) : (
        <>
          <ul className="lf-att-list">
            {stats.attention.slice(0, ATTENTION_SHOWN).map(item => (
              <AttentionRow key={item.card.id} item={item} onOpen={onOpen} />
            ))}
          </ul>
          <button type="button" className="lf-dpanel-link" onClick={() => onFilter(FILTERS.attention)}>
            {t('views.db.showAll', {count})}
            <Icon name="chevron-right" size={14} />
          </button>
        </>
      )}
    </section>
  );
}

function ListsChart({stats}: {stats: DashboardStats}) {
  const t = useT();
  const max = Math.max(1, ...stats.byLane.map(l => l.count));
  return (
    <section className="lf-dpanel" aria-labelledby="lf-flow-h">
      <div className="lf-dpanel-head">
        <h3 id="lf-flow-h" className="lf-dpanel-h">{t('views.db.byLane')}</h3>
      </div>
      {stats.byLane.length === 0 ? (
        <p className="lf-dpanel-note">{t('views.db.none')}</p>
      ) : (
        <div className="lf-flow-scroll">
          <ol className="lf-flow">
            {stats.byLane.map(l => (
              <li key={l.laneId} className="lf-flow-col" data-over={l.over ? '' : undefined}>
                <span className="lf-flow-val">{l.limit !== null ? `${l.count}/${l.limit}` : l.count}</span>
                <span className="lf-flow-track" aria-hidden="true">
                  <span className="lf-flow-bar" data-colored={l.color ? '' : undefined} ref={heightPct(barPct(l.count, max), l.color)} />
                </span>
                <span className="lf-flow-name" dir="auto" title={l.name}>{l.name}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {stats.overLimit.map(l => (
        <p key={l.laneId} className="lf-dpanel-warn">
          <Icon name="alert" size={14} />
          {t('views.db.overLimitNote', {list: l.name, count: l.count, limit: l.limit ?? 0})}
        </p>
      ))}
    </section>
  );
}

function People({stats, onFilter}: {stats: DashboardStats; onFilter: (f: BoardFilter) => void}) {
  const t = useT();
  const rows = stats.people.slice(0, PEOPLE_SHOWN);
  const none = stats.unassigned;
  return (
    <section className="lf-dpanel" aria-labelledby="lf-ppl-h">
      <div className="lf-dpanel-head">
        <h3 id="lf-ppl-h" className="lf-dpanel-h">{t('views.db.people')}</h3>
      </div>
      {rows.length === 0 && none.open + none.done === 0 ? (
        <p className="lf-dpanel-note">{t('views.db.none')}</p>
      ) : (
        <table className="lf-ppl">
          <thead>
            <tr>
              <th scope="col">{t('views.wl.person')}</th>
              <th scope="col" className="lf-ppl-n">{t('views.db.open')}</th>
              <th scope="col" className="lf-ppl-n">{t('views.db.overdue')}</th>
              <th scope="col" className="lf-ppl-n">{t('views.db.done')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(p => (
              <tr key={p.id}>
                <th scope="row">
                  <button type="button" className="lf-ppl-who" onClick={() => onFilter({memberIds: [p.id]})} aria-label={t('views.wl.show', {name: p.name})}>
                    <Avatar name={p.name} size="xs" />
                    <span dir="auto">{p.name}</span>
                  </button>
                </th>
                <td className="lf-ppl-n">{p.open}</td>
                <td className="lf-ppl-n" data-tone={p.overdue > 0 ? 'bad' : 'zero'}>{p.overdue}</td>
                <td className="lf-ppl-n" data-tone={p.done > 0 ? 'good' : 'zero'}>{p.done}</td>
              </tr>
            ))}
            {none.open + none.done > 0 && (
              <tr>
                <th scope="row">
                  <button type="button" className="lf-ppl-who is-none" onClick={() => onFilter(FILTERS.unassigned)} aria-label={t('views.db.showCards', {label: t('views.db.unassigned')})}>
                    <span className="lf-ppl-empty" aria-hidden="true" />
                    <span>{t('views.db.unassigned')}</span>
                  </button>
                </th>
                <td className="lf-ppl-n">{none.open}</td>
                <td className="lf-ppl-n" data-tone={none.overdue > 0 ? 'bad' : 'zero'}>{none.overdue}</td>
                <td className="lf-ppl-n" data-tone={none.done > 0 ? 'good' : 'zero'}>{none.done}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}

function DueDates({stats}: {stats: DashboardStats}) {
  const t = useT();
  const rows = [
    {key: 'late', label: t('views.db.overdue'), value: stats.overdue, tone: 'bad'},
    {key: 'soon', label: t('views.db.dueSoon'), value: stats.dueSoon, tone: 'warn'},
    {key: 'later', label: t('views.db.later'), value: stats.dueLater, tone: 'info'},
    {key: 'none', label: t('views.db.noDue'), value: stats.noDue, tone: 'neutral'},
  ];
  const max = Math.max(1, stats.open);
  return (
    <section className="lf-dpanel" aria-labelledby="lf-due-h">
      <div className="lf-dpanel-head">
        <h3 id="lf-due-h" className="lf-dpanel-h">{t('views.db.dueDates')}</h3>
      </div>
      <ul className="lf-due">
        {rows.map(r => (
          <li key={r.key} className="lf-due-row">
            <span className="lf-due-top">
              <span className="lf-due-label">{r.label}</span>
              <strong className="lf-due-val" data-tone={r.value > 0 ? r.tone : undefined}>{r.value}</strong>
            </span>
            <span className="lf-due-track" aria-hidden="true">
              <span className="lf-due-fill" data-tone={r.tone} ref={widthPct(barPct(r.value, max))} />
            </span>
          </li>
        ))}
      </ul>
      {stats.open > 0 && stats.noDue * 2 > stats.open && <p className="lf-dpanel-note">{t('views.db.noDueHint')}</p>}
    </section>
  );
}

/**
 * Dashboard of the board, "needs attention first": the open count and what is late or due soon on the start side; the
 * lists, the people and the due dates beside it. Every number with cards behind it links to them on the board (a filter).
 * Read only; counts the cards the client holds (LoadMoreBar loads the rest). Below, the Flow section (flow.tsx).
 */
export function DashboardView({data, actions, onOpenCard, onFilter, onBack}: Props) {
  const t = useT();
  useFirstPages(data.lanes, actions);
  const stats = useMemo(() => dashboardStats(data.lanes), [data.lanes]);
  const failed = data.lanes.filter(l => actions.failedLanes.has(l.id));
  const loading = data.lanes.some(l => !l.loaded) && failed.length === 0;

  return (
    <div className="lf-vw lf-sheet lf-dash2">
      <div className="lf-vhead">
        <h2 className="lf-vhead-h">{t('views.dashboard')}</h2>
        <Button size="sm" variant="secondary" icon="arrow-left" onClick={onBack}>{t('views.db.backToBoard')}</Button>
      </div>
      {failed.length > 0 && stats.total === 0 && (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" onClick={() => failed.forEach(l => void actions.loadLane(l.id))}>{t('common.retry')}</Button>}>
          {t('views.db.error')}
        </Notice>
      )}
      {loading && stats.total === 0 ? (
        <p className="lf-vw-note" role="status">{t('views.loadingCards')}</p>
      ) : stats.total === 0 && failed.length === 0 ? (
        <p className="lf-vw-note">{t('views.db.empty')}</p>
      ) : (
        <div className="lf-dash2-grid">
          <div className="lf-dash2-side">
            <Summary stats={stats} onFilter={onFilter} />
            <Attention stats={stats} onOpen={onOpenCard} onFilter={onFilter} />
          </div>
          <div className="lf-dash2-main">
            <ListsChart stats={stats} />
            <div className="lf-dash2-row">
              <People stats={stats} onFilter={onFilter} />
              <DueDates stats={stats} />
            </div>
          </div>
        </div>
      )}
      {/* Flow metrics (Pro and Team): from the board's history on the server, so not held back by the cards loaded here. */}
      <FlowSection boardId={data.board.id} workspaceId={data.board.workspaceId} />
      <LoadMoreBar lanes={data.lanes} actions={actions} />
    </div>
  );
}
