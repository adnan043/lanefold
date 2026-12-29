import {
  type Announcements,
  closestCorners,
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  getFirstCollision,
  MouseSensor,
  pointerWithin,
  rectIntersection,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy} from '@dnd-kit/sortable';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import type {MessageKey} from '../../i18n/core';
import {Icon, useToast} from '../../portal/ui';
import {call, type BoardData, type CardT, type LaneT} from '../api';
import {boardLabelsKey} from '../cards/use-card';
import {loadStyles} from '../styles';
import {pauseBoardSync} from '../use-board-sync';
import {CardKeyboardSensor, dragInstructionsKey} from './card-keyboard-sensor';
import type {BoardActions, Undoable} from './actions';
import type {BulkUndoStep} from './bulk-run';
import {boardPeopleQuery} from './board-people';
import {CardFace, coverAttrs, SortableCard} from './card';
import {LaneMirrors} from './mirrors';
import type {LaneHandlers} from './lane';
import {
  applyRowChange,
  buildSwimRows,
  cardDragId,
  cellDropId,
  dropPlace,
  type Grouping,
  parseDragId,
  type RowKey,
  rowChange,
  type SwimRow,
} from './swimlane-logic';
import {LoadMoreBar, useFirstPages} from './views/use-lanes-loaded';
import swimCss from './swimlanes.css?url';

void loadStyles(swimCss);

/**
 * Swimlanes (docs/product/features/swimlanes.md): the Board view as rows (a person, a label or a priority) across the
 * board's lists. Dragging a card into another row changes it, through the bulk route for that one card (it checks the
 * person may write and answers the exact inverse, so one Undo takes the drop back). Rules: swimlane-logic.ts.
 */

const MOUSE_OPTIONS = {activationConstraint: {distance: 6}};
const TOUCH_OPTIONS = {activationConstraint: {delay: 220, tolerance: 8}};
const KEYBOARD_OPTIONS = {coordinateGetter: sortableKeyboardCoordinates};

type Held = {row: RowKey; cardId: number} | null;
type Target = {row: RowKey; laneId: number; index: number};

export function Swimlanes({
  data,
  by,
  hideEmpty,
  actions,
  handlers,
  onUndoable,
  match,
}: {
  data: BoardData;
  by: Grouping;
  hideEmpty: boolean;
  actions: BoardActions;
  handlers: Omit<LaneHandlers, 'onAddCards' | 'onLoadMore'>;
  onUndoable: (label: string, undo: Undoable) => void;
  match: ((card: CardT) => boolean) | null;
}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const boardId = data.board.id;
  const canWrite = data.board.canWrite && !data.board.archived;
  useFirstPages(data.lanes, actions);

  // Drop targets: the board's labels (the bulk bar's cache) and the people who can work on cards (the members dialog's).
  const labels = useQuery({
    queryKey: boardLabelsKey(boardId),
    queryFn: () => call<{items: {id: number; name: string; colorHex: string}[]}>('GET', `/boards/${boardId}/labels`),
    enabled: by === 'label',
    staleTime: 30_000,
  });
  const people = useQuery({...boardPeopleQuery(boardId), enabled: by === 'assignee'});
  const targets = useMemo(
    () => ({people: (people.data?.items ?? []).filter(p => p.role !== 'viewer'), labels: labels.data?.items ?? []}),
    [people.data, labels.data]
  );
  const rows = useMemo(() => buildSwimRows(data.lanes, by, {match, targets, hideEmpty}), [data.lanes, by, match, targets, hideEmpty]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [closed, setClosed] = useState<ReadonlySet<RowKey>>(new Set());
  const nameOf = useRowName();

  const [held, setHeld] = useState<Held>(null);
  const [overCell, setOverCell] = useState<string | null>(null);
  useEffect(() => () => pauseBoardSync(false), []);
  const sensors = useSensors(useSensor(MouseSensor, MOUSE_OPTIONS), useSensor(TouchSensor, TOUCH_OPTIONS), useSensor(CardKeyboardSensor, KEYBOARD_OPTIONS));

  /** The cell and the card list a drag id points at, from the rows on screen. */
  const cellOf = (row: RowKey, laneId: number) => rowsRef.current.find(r => r.key === row)?.lanes.find(l => l.id === laneId) ?? null;
  const findInRow = (row: RowKey, cardId: number) => {
    for (const lane of rowsRef.current.find(r => r.key === row)?.lanes ?? []) {
      const index = lane.cards.findIndex(c => c.id === cardId);
      if (index >= 0) return {lane, index, card: lane.cards[index]!};
    }
    return null;
  };

  // Pointer: the cell or card under it, then the closest card inside that cell. Keyboard: the nearest corners.
  const keyboard = useRef(false);
  const collision = useCallback<CollisionDetection>(args => {
    if (keyboard.current) return closestCorners(args);
    const hits = pointerWithin(args);
    const found = hits.length ? hits : rectIntersection(args);
    let overId = getFirstCollision(found, 'id');
    if (overId == null) return [];
    const cell = parseDragId(overId);
    if (cell?.type === 'cell') {
      const lane = rowsRef.current.find(r => r.key === cell.row)?.lanes.find(l => l.id === cell.id);
      if (lane?.cards.length) {
        const inCell = new Set<string | number>(lane.cards.map(c => cardDragId(cell.row, c.id)));
        const nearest = closestCorners({...args, droppableContainers: args.droppableContainers.filter(c => inCell.has(c.id))});
        overId = nearest[0]?.id ?? overId;
      }
    }
    return [{id: overId}];
  }, []);

  const targetOf = (event: DragOverEvent | DragEndEvent): Target | null => {
    const over = event.over ? parseDragId(event.over.id) : null;
    if (!over) return null;
    if (over.type === 'cell') return {row: over.row, laneId: over.id, index: cellOf(over.row, over.id)?.cards.length ?? 0};
    const at = findInRow(over.row, over.id);
    if (!at) return null;
    const translated = event.active.rect.current.translated;
    const below = translated && event.over ? translated.top > event.over.rect.top + event.over.rect.height / 2 : false;
    return {row: over.row, laneId: at.lane.id, index: at.index + (below ? 1 : 0)};
  };

  const onDragStart = (event: DragStartEvent) => {
    const a = parseDragId(event.active.id);
    keyboard.current = event.activatorEvent instanceof KeyboardEvent;
    pauseBoardSync(true);
    setHeld(a?.type === 'card' ? {row: a.row, cardId: a.id} : null);
  };
  const onDragOver = (event: DragOverEvent) => {
    const target = targetOf(event);
    setOverCell(target ? cellDropId(target.row, target.laneId) : null);
  };
  const reset = () => {
    keyboard.current = false;
    setHeld(null);
    setOverCell(null);
    pauseBoardSync(false);
  };
  const onDragEnd = (event: DragEndEvent) => {
    const from = held;
    const target = targetOf(event);
    reset();
    if (!from || !target) return;
    void commitDrop(from, target);
  };

  /** One drop: the exact move (when the place changed), then the row's change through the bulk route; one Undo for both. */
  const commitDrop = async (from: NonNullable<Held>, to: Target) => {
    const board = queryClient.getQueryData<BoardData>(['board', boardId]);
    const fullLane = board?.lanes.find(l => l.id === to.laneId);
    const origin = board?.lanes.find(l => l.cards.some(c => c.id === from.cardId));
    const card = origin?.cards.find(c => c.id === from.cardId);
    const cell = cellOf(to.row, to.laneId);
    if (!board || !fullLane || !origin || !card || !cell) return;
    // Inside its own row the cell shows the card itself; drop indexes count it out (dropPlace removes it).
    const sameCell = from.row === to.row && origin.id === to.laneId;
    const index = sameCell && to.index > cell.cards.findIndex(c => c.id === card.id) ? to.index - 1 : to.index;
    const place = dropPlace(fullLane, cell.cards, card.id, index);
    let moveUndo: Undoable = null;
    if (place === 'last') {
      const rest = fullLane.cards.filter(c => c.id !== card.id);
      moveUndo = actions.moveCardAfter(card.id, to.laneId, rest.at(-1)?.id ?? null, rest.length);
    } else if (place !== 'keep') {
      const rest = fullLane.cards.filter(c => c.id !== card.id);
      const now = origin.id === to.laneId ? (rest[origin.cards.findIndex(c => c.id === card.id) - 1]?.id ?? null) : undefined;
      if (now !== place.afterId) moveUndo = actions.moveCardAfter(card.id, to.laneId, place.afterId);
    }
    const steps = rowChange(by, from.row, to.row, card);
    if (!steps.length) {
      if (moveUndo) onUndoable(t('polish.cardMoved'), moveUndo);
      return;
    }
    // Show it in the new row at once; the board's sync (after each bulk answer) confirms it.
    const names = {
      people: new Map(targets.people.map(p => [p.id, p.name] as const)),
      labels: new Map(targets.labels.map(l => [l.id, {name: l.name, colorHex: l.colorHex}] as const)),
    };
    queryClient.setQueryData<BoardData>(['board', boardId], current =>
      current ? {...current, lanes: current.lanes.map(l => ({...l, cards: l.cards.map(c => (c.id === card.id ? applyRowChange(c, steps, names) : c))}))} : current
    );
    const undo: BulkUndoStep[][] = [];
    try {
      for (const step of steps) {
        const answer = await actions.bulkCards([card.id], step);
        if (answer.undo?.length) undo.unshift(answer.undo);
      }
    } catch (error) {
      toast.danger(errorMessage(error));
      void queryClient.invalidateQueries({queryKey: ['board', boardId]});
    }
    if (!undo.length && !moveUndo) return;
    onUndoable(t('sw.changed'), {
      token: {},
      run: () => {
        void actions.undoBulk(undo.flat()).then(result => {
          if (result.failed) toast.danger(errorMessage(result.failed));
          moveUndo?.run();
        });
      },
    });
  };

  const heldCard = useMemo(() => (held ? (findInRow(held.row, held.cardId)?.card ?? null) : null), [held, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const announcements = useMemo<Announcements>(() => {
    const where = (id: string | number | undefined) => {
      const p = id === undefined ? null : parseDragId(id);
      if (!p) return null;
      const row = rowsRef.current.find(r => r.key === p.row);
      const lane = p.type === 'cell' ? row?.lanes.find(l => l.id === p.id) : row?.lanes.find(l => l.cards.some(c => c.id === p.id));
      return row && lane ? {row: nameOf(row), list: lane.name} : null;
    };
    const title = (id: string | number) => {
      const p = parseDragId(id);
      return p ? (findInRow(p.row, p.id)?.card.title ?? '') : '';
    };
    return {
      onDragStart: ({active}) => t('dnd.pickedUpCard', {title: title(active.id)}),
      onDragOver: ({active, over}) => {
        const w = where(over?.id);
        return w ? t('sw.dnd.over', {title: title(active.id), row: w.row, list: w.list}) : undefined;
      },
      onDragEnd: ({active, over}) => {
        const w = where(over?.id);
        return w ? t('sw.dnd.dropped', {title: title(active.id), row: w.row, list: w.list}) : undefined;
      },
      onDragCancel: () => t('dnd.cancelled'),
    };
  }, [t, nameOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const accessibility = useMemo(() => ({announcements, screenReaderInstructions: {draggable: t(dragInstructionsKey())}}), [announcements, t]);

  const cardHandlers = useMemo(
    () => ({onEdit: handlers.onEditCard, onArchive: handlers.onArchiveCard, onMove: handlers.onMoveCard, onCopyLink: handlers.onCopyCardLink, onToggleDone: handlers.onToggleCardDone}),
    [handlers.onEditCard, handlers.onArchiveCard, handlers.onMoveCard, handlers.onCopyCardLink, handlers.onToggleCardDone]
  );
  const setCols = useCallback((node: HTMLDivElement | null) => node?.style.setProperty('--swim-cols', String(data.lanes.length)), [data.lanes.length]);

  return (
    <div className="lf-swim-wrap">
      <LoadMoreBar lanes={data.lanes} actions={actions} />
      {rows.length === 0 ? (
        <p className="lf-empty">{t('sw.empty')}</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={reset} accessibility={accessibility}>
          <div className="lf-swim" ref={setCols}>
            <div className="lf-swim-heads" aria-hidden="true">
              {data.lanes.map(lane => (
                <div key={lane.id} className="lf-swim-head">
                  <span className="lf-swim-head-name">{lane.name}</span>
                  <span className="lf-swim-count">{lane.cardCount}</span>
                </div>
              ))}
            </div>
            {rows.map(row => {
              const open = !closed.has(row.key);
              const regionId = `swim-${row.key.replace(/[^a-z0-9]/gi, '-')}`;
              return (
                <section key={row.key} className="lf-swim-row" data-empty={row.cardCount === 0 ? '' : undefined} aria-labelledby={`${regionId}-h`}>
                  <h3 className="lf-swim-row-head" id={`${regionId}-h`}>
                    <button
                      type="button"
                      className="lf-swim-toggle"
                      aria-expanded={open}
                      aria-controls={regionId}
                      onClick={() =>
                        setClosed(cur => {
                          const next = new Set(cur);
                          if (!next.delete(row.key)) next.add(row.key);
                          return next;
                        })
                      }>
                      <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
                      <RowMark row={row} />
                      <span className="lf-swim-name">{nameOf(row)}</span>
                      <span className="lf-swim-count">{row.cardCount}</span>
                    </button>
                  </h3>
                  <div id={regionId} className="lf-swim-cells" hidden={!open}>
                    {open &&
                      row.lanes.map(lane => (
                        <SwimCell key={lane.id} row={row.key} lane={lane} canWrite={canWrite} handlers={cardHandlers} over={overCell === cellDropId(row.key, lane.id)} label={`${nameOf(row)}, ${lane.name}`} />
                      ))}
                  </div>
                </section>
              );
            })}
            {(data.mirrors?.length ?? 0) > 0 && <MirrorRow lanes={data.lanes} match={match} />}
          </div>
          <DragOverlay>
            {heldCard ? (
              <div className="lf-card lf-card-overlay" {...coverAttrs(heldCard)}>
                <CardFace card={heldCard} canWrite={false} />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}
    </div>
  );
}

type CardHandlers = Parameters<typeof SortableCard>[0]['handlers'];

/** Mirrors (docs/product/features/card-links.md): one last row under the groups, each list's mirrors in its column. */
function MirrorRow({lanes, match}: {lanes: LaneT[]; match?: ((card: CardT) => boolean) | null}) {
  const t = useT();
  return (
    <section className="lf-swim-row" aria-labelledby="swim-mirrors-h">
      <h3 className="lf-swim-row-head" id="swim-mirrors-h">
        <span className="lf-swim-toggle">
          <Icon name="layers" size={16} />
          <span className="lf-swim-name">{t('mirror.listLabel')}</span>
        </span>
      </h3>
      <div className="lf-swim-cells">
        {lanes.map(lane => (
          <div key={lane.id} className="lf-swim-cell" role="group" aria-label={`${t('mirror.listLabel')}, ${lane.name}`}>
            <LaneMirrors laneId={lane.id} match={match} />
          </div>
        ))}
      </div>
    </section>
  );
}

/** One row × list: a drop target holding that row's cards of the list, sortable inside. */
const SwimCell = memo(function SwimCell({row, lane, canWrite, handlers, over, label}: {row: RowKey; lane: LaneT; canWrite: boolean; handlers: CardHandlers; over: boolean; label: string}) {
  const drop = useDroppable({id: cellDropId(row, lane.id), data: {type: 'cell'}});
  const ids = useMemo(() => lane.cards.map(c => cardDragId(row, c.id)), [lane.cards, row]);
  return (
    <div ref={drop.setNodeRef} className="lf-swim-cell" data-over={over ? '' : undefined} role="group" aria-label={label}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="lf-cards">
          {lane.cards.map(card => (
            <SortableCard key={card.id} card={card} canWrite={canWrite} handlers={handlers} dragId={cardDragId(row, card.id)} />
          ))}
        </ul>
      </SortableContext>
    </div>
  );
});

/** A label row's colour dot or a priority row's mark; nothing for people and the "none" rows (the name says it). */
function RowMark({row}: {row: SwimRow}) {
  const paint = useCallback((node: HTMLSpanElement | null) => node?.style.setProperty('--swim-dot', row.colorHex ?? 'transparent'), [row.colorHex]);
  if (row.kind === 'label' && row.colorHex) return <span className="lf-swim-dot" ref={paint} aria-hidden="true" />;
  if (row.kind === 'priority' && row.key !== 'p:none') return <span className="lf-swim-pri" data-p={row.key.slice(2)} aria-hidden="true" />;
  return null;
}

function useRowName() {
  const t = useT();
  return useCallback(
    (row: SwimRow): string => {
      if (row.name) return row.name;
      if (row.kind === 'priority') return row.key === 'p:none' ? t('sw.noPriority') : t(`card.priority.${row.key.slice(2)}` as MessageKey);
      return t(row.kind === 'assignee' ? 'sw.noOne' : 'sw.noLabel');
    },
    [t]
  );
}
