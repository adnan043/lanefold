import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {useI18n, useT} from '../../../i18n';
import {Badge, Button, type Column, DataTable, EmptyState, Notice, Select, useToast} from '../../../portal/ui';
import {DatePicker} from '../../../portal/ui/popover';
import {call, type BoardData, type CardT, type LaneT} from '../../api';
import {type AnyFieldValue, parseFieldUrl, shortUrl} from '../../../lib/field-values';
import {type BoardActions, isTemp, type Undoable} from '../actions';
import {MAX_SELECTED, useIsSelected, useSelectedIds, useSelection} from '../selection';
import {loadLimited, useFirstPages} from './use-lanes-loaded';
import {
  DEFAULT_SORT,
  fieldSortValue,
  formatSort,
  lanesToLoad,
  loadedCards,
  nextSort,
  parseSort,
  type Row,
  type Sort,
  type SortKey,
  sortRows,
  TABLE_MAX_CARDS,
  tableLimitReached,
  tableRows,
  tableSortKey,
  unselected,
} from './view-logic';

/**
 * The board as a sortable table (docs/product/features/table-view.md). Same data as the board (the cached query, kept
 * fresh by the sync poll); every edit goes through the board's own actions (optimistic, rolled back with a message).
 */

type FieldT = {id: number; name: string; type: string; options: {id: number; name: string; colorHex: string}[]};
type FieldValuesT = {fields: FieldT[]; values: Record<string, Record<string, AnyFieldValue>>; partial: boolean; rev: string};

/** The board's fields and its open cards' values, read again when the board's revision moves (someone changed it). */
function useFieldValues(boardId: number, rev: string) {
  return useQuery({
    queryKey: ['field-values', boardId, rev],
    queryFn: () => call<FieldValuesT>('GET', `/boards/${boardId}/field-values`),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: 1,
  });
}

/** The sort, remembered per person per board (storage can be blocked: then it lasts until the page closes). */
function useTableSort(userId: number | null, boardId: number): [Sort, (sort: Sort) => void] {
  const key = tableSortKey(userId, boardId);
  const read = (): Sort => {
    try {
      return parseSort(window.localStorage.getItem(key));
    } catch {
      return DEFAULT_SORT;
    }
  };
  const [sort, setSort] = useState<Sort>(read);
  useEffect(() => setSort(read()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = useCallback(
    (next: Sort) => {
      setSort(next);
      try {
        window.localStorage.setItem(key, formatSort(next));
      } catch {
        /* private mode */
      }
    },
    [key]
  );
  return [sort, choose];
}

/**
 * Every page of every lane, up to TABLE_MAX_CARDS loaded cards: first pages as the other views load them, then each
 * lane's next page in turn (at most 4 requests at once). A page is asked once per lane length, so a failed one is not
 * asked again on each board update; `retry` asks again.
 */
function useAllPages(lanes: LaneT[], actions: BoardActions) {
  useFirstPages(lanes, actions);
  const asked = useRef(new Set<string>());
  const [busy, setBusy] = useState(0);
  const [nudge, setNudge] = useState(0);
  const {loadLane} = actions;
  useEffect(() => {
    const ids = lanesToLoad(lanes, asked.current);
    if (!ids.length) return;
    for (const lane of lanes) if (ids.includes(lane.id)) asked.current.add(`${lane.id}:${lane.cards.length}`);
    setBusy(n => n + 1);
    void loadLimited(ids, loadLane).finally(() => setBusy(n => n - 1));
  }, [lanes, loadLane, nudge]);
  const retry = useCallback(() => {
    asked.current.clear();
    setNudge(n => n + 1);
  }, []);
  return {busy: busy > 0, retry};
}

/** The column's name before its value on a phone, where rows become cards (the kit labels plain-text headers only). */
const PhoneLabel = ({children}: {children: string}) => (
  <span className="lf-vt-plabel" aria-hidden="true">
    {children}
  </span>
);

type CellState = 'idle' | 'saving' | 'failed';

/** A cell's save: pending while the write is out, then nothing (saved) or "Not saved" (rolled back; the toast says why). */
function useCellSave() {
  const [state, setState] = useState<CellState>('idle');
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    []
  );
  const run = useCallback((write: () => Promise<boolean>) => {
    setState('saving');
    void write().then(ok => {
      if (alive.current) setState(ok ? 'idle' : 'failed');
    });
  }, []);
  return {state, run};
}

function CellStatus({state}: {state: CellState}) {
  const t = useT();
  if (state === 'saving') return <span className="lf-vt-status" role="status">{t('common.saving')}</span>;
  if (state === 'failed') return <span className="lf-vt-status is-error" role="status">{t('views.table.notSaved')}</span>;
  return null;
}

function SelectBox({card}: {card: CardT}) {
  const t = useT();
  const toast = useToast();
  const selection = useSelection();
  const selected = useIsSelected(card.id);
  if (!selection || isTemp(card.id)) return null;
  return (
    <input
      type="checkbox"
      className="lf-vt-check"
      checked={selected}
      aria-label={t('bulk.selectCard', {title: card.title})}
      onChange={() => {
        if (selection.toggle(card.id)) toast.danger(t('bulk.limit', {max: MAX_SELECTED}));
      }}
    />
  );
}

function SelectAllBox({rows}: {rows: Row[]}) {
  const t = useT();
  const toast = useToast();
  const selection = useSelection();
  const ids = useSelectedIds();
  const ref = useRef<HTMLInputElement>(null);
  const shown = rows.filter(r => !isTemp(r.card.id));
  const ticked = shown.filter(r => ids.has(r.card.id)).length;
  const all = shown.length > 0 && ticked === shown.length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = ticked > 0 && !all;
  }, [ticked, all]);
  if (!selection) return null;
  return (
    <input
      ref={ref}
      type="checkbox"
      className="lf-vt-check"
      checked={all}
      disabled={shown.length === 0}
      aria-label={t('views.table.selectAll')}
      onChange={() => {
        if (ticked > 0) selection.clear();
        else if (selection.addMany(unselected(shown, id => ids.has(id)))) toast.danger(t('bulk.limit', {max: MAX_SELECTED}));
      }}
    />
  );
}

function ListCell({row, lanes, actions, onUndoable}: {row: Row; lanes: LaneT[]; actions: BoardActions; onUndoable: (label: string, item: Undoable) => void}) {
  const t = useT();
  const {card} = row;
  const options = lanes
    .filter(lane => !isTemp(lane.id))
    .map(lane => ({
      value: String(lane.id),
      label: lane.id !== card.laneId && lane.wipLimit !== null && lane.cardCount >= lane.wipLimit ? t('views.table.listFull', {name: lane.name}) : lane.name,
    }));
  return (
    <Select
      className="lf-vt-select"
      aria-label={t('views.table.listOf', {title: card.title})}
      options={options}
      value={String(card.laneId)}
      disabled={isTemp(card.id)}
      onChange={event => {
        const laneId = Number(event.target.value);
        const lane = lanes.find(l => l.id === laneId);
        if (!lane || laneId === card.laneId) return;
        // The END of the target list, as the board's "Move" does.
        const others = lane.cards.filter(c => c.id !== card.id);
        const undoable = actions.moveCardAfter(card.id, laneId, others.at(-1)?.id ?? null, others.length);
        onUndoable(t('views.table.moved', {name: lane.name}), undoable);
      }}
    />
  );
}

function DueCell({card, actions}: {card: CardT; actions: BoardActions}) {
  const t = useT();
  const {locale, firstDayOfWeek} = useI18n();
  const save = useCellSave();
  return (
    <span className="lf-vt-edit" aria-busy={save.state === 'saving' || undefined}>
      <DatePicker
        value={card.dueDate ?? ''}
        label={t('views.table.dueOf', {title: card.title})}
        placeholder={t('views.table.noDue')}
        locale={locale}
        firstDayOfWeek={firstDayOfWeek as 0}
        clearable
        min={card.startDate ?? undefined}
        disabled={save.state === 'saving' || isTemp(card.id)}
        onChange={iso => {
          const next = iso || null;
          if (next === card.dueDate) return;
          save.run(() => actions.updateCard(card.id, {dueDate: next}));
        }}
      />
      <CellStatus state={save.state} />
    </span>
  );
}

const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;

function PriorityCell({card, actions}: {card: CardT; actions: BoardActions}) {
  const t = useT();
  const save = useCellSave();
  return (
    <span className="lf-vt-edit" aria-busy={save.state === 'saving' || undefined}>
      <Select
        className="lf-vt-select"
        aria-label={t('views.table.priorityOf', {title: card.title})}
        options={PRIORITIES.map(p => ({value: p, label: t(`card.priority.${p}` as 'card.priority.low')}))}
        value={card.priority}
        disabled={save.state === 'saving' || isTemp(card.id)}
        onChange={event => {
          const priority = event.target.value;
          if (priority === card.priority) return;
          save.run(() => actions.updateCard(card.id, {priority}));
        }}
      />
      <CellStatus state={save.state} />
    </span>
  );
}

export function TableView({
  data,
  match,
  userId,
  actions,
  onOpenCard,
  onUndoable,
  onClearFilter,
}: {
  data: BoardData;
  match: ((card: CardT) => boolean) | null;
  userId: number | null;
  actions: BoardActions;
  onOpenCard: (card: CardT) => void;
  onUndoable: (label: string, item: Undoable) => void;
  onClearFilter: () => void;
}) {
  const t = useT();
  const {locale, formatDate} = useI18n();
  const board = data.board;
  const canWrite = board.canWrite && !board.archived;
  const [sort, setSort] = useTableSort(userId, board.id);
  const pages = useAllPages(data.lanes, actions);
  const fieldsQuery = useFieldValues(board.id, board.rev);
  const fields = fieldsQuery.data?.fields;
  const values = fieldsQuery.data?.values;

  // A remembered sort on a field that is gone falls back to board order.
  // A remembered sort on Votes falls back too while the board's Voting is off (the column is hidden).
  const voting = data.board.voting === true;
  const activeSort: Sort =
    (sort.key.startsWith('field:') && fields && !fields.some(f => `field:${f.id}` === sort.key)) || (sort.key === 'votes' && !voting) ? DEFAULT_SORT : sort;
  const {rows: unsorted, capped} = useMemo(() => tableRows(data.lanes, match), [data.lanes, match]);
  const rows = useMemo(() => {
    const byId = new Map((fields ?? []).map(f => [f.id, f]));
    const fieldValue = (cardId: number, fieldId: number) => {
      const field = byId.get(fieldId);
      return field ? fieldSortValue(field, values?.[String(cardId)]?.[String(fieldId)]) : undefined;
    };
    return sortRows(unsorted, activeSort, locale, fieldValue);
  }, [unsorted, activeSort, locale, fields, values]);

  const date = (iso: string | null | undefined) => (iso ? formatDate(`${iso}T00:00:00Z`, {dateStyle: 'medium', timeZone: 'UTC'}) : null);
  const head = (key: SortKey, label: string) => {
    const on = activeSort.key === key;
    const state = on ? `, ${t(activeSort.dir === 'asc' ? 'views.table.sortedAsc' : 'views.table.sortedDesc')}` : '';
    return (
      <button type="button" className="lf-vt-sort" aria-label={`${t('views.table.sortBy', {column: label})}${state}`} onClick={() => setSort(nextSort(activeSort, key))}>
        <span dir="auto">{label}</span>
        <span aria-hidden="true" className="lf-vt-arrow">{on ? (activeSort.dir === 'asc' ? '▲' : '▼') : ''}</span>
      </button>
    );
  };

  const fieldColumns: Column<Row>[] = (fields ?? []).map(field => ({
    key: `field-${field.id}`,
    header: head(`field:${field.id}`, field.name),
    hideOnMobile: true,
    cell: ({card}: Row) => {
      const v = values?.[String(card.id)]?.[String(field.id)];
      if (v === undefined) return null;
      if (field.type === 'checkbox') return v === true ? <span aria-label={t('cf.yes')}>✓</span> : null;
      if (field.type === 'date' && typeof v === 'string') return date(v);
      if (field.type === 'dropdown') {
        const option = field.options.find(o => o.id === v);
        return option ? <Badge>{option.name}</Badge> : null;
      }
      if (field.type === 'multi') {
        const chosen = Array.isArray(v) ? field.options.filter(o => v.includes(o.id)) : [];
        return chosen.length ? (
          <span className="lf-vt-tags">
            {chosen.map(o => (
              <Badge key={o.id}>{o.name}</Badge>
            ))}
          </span>
        ) : null;
      }
      if (field.type === 'url') {
        const href = typeof v === 'string' ? parseFieldUrl(v) : null;
        return href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" title={href} dir="ltr">
            {shortUrl(href, 32)}
            <span className="sr-only"> {t('cd.fieldNewTab')}</span>
          </a>
        ) : null;
      }
      if (field.type === 'person') {
        if (typeof v !== 'object' || Array.isArray(v)) return null;
        return v.former ? <span className="lf-vt-muted">{t('cd.fieldFormerMember')}</span> : <span dir="auto">{v.name}</span>;
      }
      return <span dir="auto">{String(v)}</span>;
    },
  }));

  const columns: Column<Row>[] = [
    ...(canWrite ? [{key: 'select', header: <SelectAllBox rows={rows} />, width: 'shrink' as const, hideOnMobile: true, cell: ({card}: Row) => <SelectBox card={card} />}] : []),
    {key: 'number', header: head('number', t('views.table.number')), width: 'shrink', hideOnMobile: true, cell: ({card}) => (card.number == null ? null : <span className="lf-vt-num">#{card.number}</span>)},
    {
      key: 'title',
      header: head('title', t('views.table.title')),
      cell: ({card}) => (
        <span className="lf-vt-title">
          {/* A colour cover shows as a small dot of its colour (covers.css); decorative, the card panel names it. */}
          {card.coverColor && card.coverAttachmentId == null && <span className="lf-cover-dot" data-cover-color={card.coverColor} aria-hidden="true" />}
          <button type="button" className="lf-vt-open" aria-label={t('views.table.openCard', {title: card.title})} dir="auto" onClick={() => onOpenCard(card)}>
            {card.title}
          </button>
          {card.completed && <Badge tone="success">{t('views.table.done')}</Badge>}
        </span>
      ),
    },
    {
      key: 'lane',
      header: head('lane', t('views.table.lane')),
      cell: row => (
        <>
          <PhoneLabel>{t('views.table.lane')}</PhoneLabel>
          {canWrite ? <ListCell row={row} lanes={data.lanes} actions={actions} onUndoable={onUndoable} /> : <span dir="auto">{row.laneName}</span>}
        </>
      ),
    },
    {
      key: 'due',
      header: head('due', t('views.table.due')),
      width: 'shrink',
      cell: ({card}) => (
        <>
          <PhoneLabel>{t('views.table.due')}</PhoneLabel>
          {canWrite ? <DueCell card={card} actions={actions} /> : (date(card.dueDate) ?? <span className="lf-vt-muted">{t('views.table.noDue')}</span>)}
        </>
      ),
    },
    {key: 'start', header: head('start', t('views.table.start')), width: 'shrink', hideOnMobile: true, cell: ({card}) => date(card.startDate)},
    {
      key: 'labels',
      header: head('labels', t('views.table.labels')),
      hideOnMobile: true,
      cell: ({card}) => (card.labels?.length ? <span className="lf-vt-tags">{card.labels.map(l => <Badge key={l.id}>{l.name}</Badge>)}</span> : null),
    },
    {key: 'members', header: head('members', t('views.table.assignees')), hideOnMobile: true, cell: ({card}) => (card.members?.length ? <span dir="auto">{card.members.map(m => m.name).join(', ')}</span> : null)},
    {
      key: 'priority',
      header: head('priority', t('views.table.priority')),
      width: 'shrink',
      hideOnMobile: true,
      cell: ({card}) => (canWrite ? <PriorityCell card={card} actions={actions} /> : card.priority === 'none' ? null : t(`card.priority.${card.priority}` as 'card.priority.low')),
    },
    {
      key: 'checklist',
      header: head('checklist', t('views.table.checklist')),
      width: 'shrink',
      hideOnMobile: true,
      cell: ({card}) => (card.checklistTotal > 0 ? <span aria-label={t('views.table.checklistValue', {done: card.checklistDone, total: card.checklistTotal})}>{`${card.checklistDone}/${card.checklistTotal}`}</span> : null),
    },
    {
      key: 'subcards',
      header: head('subcards', t('subcards.column')),
      width: 'shrink',
      hideOnMobile: true,
      cell: ({card}) => (card.subTotal ? <span aria-label={t('subcards.progressLabel', {done: card.subDone ?? 0, total: card.subTotal})}>{`${card.subDone ?? 0}/${card.subTotal}`}</span> : null),
    },
    {key: 'comments', header: head('comments', t('views.table.comments')), width: 'shrink', align: 'end', hideOnMobile: true, cell: ({card}) => (card.commentCount > 0 ? card.commentCount : null)},
    // Voting (docs/product/features/card-voting.md): only while the board's setting is on.
    ...(voting
      ? [{key: 'votes', header: head('votes', t('cd.votes')), width: 'shrink' as const, align: 'end' as const, hideOnMobile: true, cell: ({card}: Row) => (card.voteCount ? <span title={t('cd.voteCount', {count: card.voteCount})}>{card.voteCount}</span> : null)}]
      : []),
    ...fieldColumns,
  ];

  const failed = data.lanes.filter(l => actions.failedLanes.has(l.id));
  const firstPagesPending = data.lanes.some(l => !l.loaded && !actions.failedLanes.has(l.id));
  const loading = pages.busy || firstPagesPending;
  // Under the cap, a lane with more cards and nothing loading: its next page failed.
  const stalled = !loading && loadedCards(data.lanes) < TABLE_MAX_CARDS && data.lanes.some(l => l.loaded && l.hasMore);
  const limit = capped || tableLimitReached(data.lanes);

  return (
    <div className="lf-vw lf-vw-table">
      {limit && <Notice tone="info">{t('views.table.capped', {max: TABLE_MAX_CARDS})}</Notice>}
      {fieldsQuery.data?.partial && <Notice tone="info">{t('views.table.fieldsPartial')}</Notice>}
      {fieldsQuery.isError && !fieldsQuery.data && (
        <Notice tone="warning" action={<Button size="sm" variant="secondary" onClick={() => void fieldsQuery.refetch()}>{t('common.retry')}</Button>}>
          {t('views.table.fieldsFailed')}
        </Notice>
      )}
      {(failed.length > 0 || stalled) && (
        <Notice
          tone="warning"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (failed.length) void loadLimited(failed.map(l => l.id), actions.loadLane);
                pages.retry();
              }}>
              {t('common.retry')}
            </Button>
          }>
          {t('views.loadFailed')}
        </Notice>
      )}
      {loading && rows.length > 0 && <p className="lf-vw-note" role="status">{t('views.loadingCards')}</p>}
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={r => r.card.id}
        caption={t('views.table.caption')}
        virtualize={{estimate: 52}}
        loading={loading && rows.length === 0}
        empty={
          loading ? undefined : match ? (
            <EmptyState icon="filter" title={t('views.table.noMatch')} action={<Button variant="secondary" onClick={onClearFilter}>{t('filters.clear')}</Button>}>
              {t('views.table.noMatchBody')}
            </EmptyState>
          ) : (
            <EmptyState icon="list" title={t('views.table.empty')}>
              {t('views.table.emptyBody')}
            </EmptyState>
          )
        }
      />
    </div>
  );
}
