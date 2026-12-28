import {type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';

import {useI18n, useT} from '../../../i18n';
import {Button, Icon, IconButton, Notice, useToast} from '../../../portal/ui';
import {todayISO} from '../../../portal/ui/date';
import type {BoardData, CardT} from '../../api';
import {pauseBoardSync} from '../../use-board-sync';
import {type BoardActions, isTemp, type Undoable} from '../actions';
import {
  DAY_PX,
  type DatesPatch,
  datesInOrder,
  datesPatch,
  dayAt,
  daysBetween,
  type Edit,
  editSpan,
  parseZoom,
  placeSpan,
  scale,
  scheduleOn,
  shiftAnchor,
  shiftDueAt,
  type Span,
  timelineSections,
  type Tick,
  weekendOffsets,
  type Window,
  windowFor,
  type Zoom,
  ZOOMS,
  zoomStorageKey,
} from './timeline-logic';
import {LoadMoreBar, useFirstPages} from './use-lanes-loaded';
import {loadStyles} from '../../styles';
import timelineCss from './timeline.css?url';

void loadStyles(timelineCss);

/**
 * The Timeline view (docs/product/features/timeline-view.md): dated cards as bars under their list, undated ones in a
 * tray. Bars move and resize with the pointer (or Space + arrows); each change is ONE `actions.setDates` (PATCH
 * /cards/:id/details, which checks write access and the date order) with one Undo. Rules: timeline-logic.ts.
 */

/** Positions go through CSS custom properties set on the element (the CSP allows `element.style`, never `style=""`). */
const vars = (values: Record<string, string | number>) => (el: HTMLElement | null) => {
  if (el) for (const [name, value] of Object.entries(values)) el.style.setProperty(name, String(value));
};

/** Pixels the pointer must travel before a press becomes a drag (a shorter one is a click that opens the card). */
const DRAG_SLOP = 4;

function useZoom(userId: number | null, boardId: number): [Zoom, (zoom: Zoom) => void] {
  const key = zoomStorageKey(userId, boardId);
  const read = () => {
    try {
      return parseZoom(window.localStorage.getItem(key));
    } catch {
      return parseZoom(null);
    }
  };
  const [zoom, setZoom] = useState<Zoom>(read);
  useEffect(() => setZoom(read()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = useCallback(
    (next: Zoom) => {
      setZoom(next);
      try {
        window.localStorage.setItem(key, next);
      } catch {
        /* private mode: the choice lasts until the page closes */
      }
    },
    [key]
  );
  return [zoom, choose];
}

/** A bar being changed: by the pointer (`pointer`) or the keyboard. `delta` is in days. */
type Held = {cardId: number; edit: Edit; delta: number; pointer: boolean};
/** A tray card being dragged onto the timeline: where the pointer is, and the day under it (null: not over the timeline). */
type Carry = {card: CardT; x: number; y: number; day: string | null};

export function TimelineView({
  data,
  match,
  userId,
  actions,
  onOpenCard,
  onUndoable,
}: {
  data: BoardData;
  match: ((card: CardT) => boolean) | null;
  userId: number | null;
  actions: BoardActions;
  onOpenCard: (card: CardT) => void;
  onUndoable: (label: string, undo: Undoable) => void;
}) {
  const t = useT();
  const toast = useToast();
  const {firstDayOfWeek, formatDate} = useI18n();
  const boardId = data.board.id;
  const canWrite = data.board.canWrite && !data.board.archived;
  const today = todayISO();
  const [zoom, setZoom] = useZoom(userId, boardId);
  const [anchor, setAnchor] = useState(today);
  const [folded, setFolded] = useState<ReadonlySet<number>>(new Set());
  const [held, setHeld] = useState<Held | null>(null);
  const [carry, setCarry] = useState<Carry | null>(null);
  const [announce, setAnnounce] = useState('');
  const scroller = useRef<HTMLDivElement | null>(null);
  const scaleRef = useRef<HTMLDivElement | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  /** A pointer drag just ended: the click that follows must not open the card. */
  const swallowClick = useRef(false);
  useFirstPages(data.lanes, actions);
  useEffect(() => () => pauseBoardSync(false), []);

  const win = useMemo(() => windowFor(zoom, anchor, firstDayOfWeek), [zoom, anchor, firstDayOfWeek]);
  const dayPx = DAY_PX[zoom];
  const ticks = useMemo(() => scale(win, zoom, firstDayOfWeek), [win, zoom, firstDayOfWeek]);
  const weekends = useMemo(() => (zoom === 'quarters' ? [] : weekendOffsets(win)), [win, zoom]);
  const {sections, unscheduled} = useMemo(() => timelineSections(data.lanes, match), [data.lanes, match]);
  const todayAt = daysBetween(win.start, today);

  const fmt = useCallback((iso: string, options: Intl.DateTimeFormatOptions) => formatDate(`${iso}T00:00:00Z`, {...options, timeZone: 'UTC'}), [formatDate]);
  const long = useCallback((iso: string) => fmt(iso, {dateStyle: 'medium'}), [fmt]);
  const rtl = () => (scroller.current ? getComputedStyle(scroller.current).direction === 'rtl' : false);

  // Open on the anchor (today at first; a page or a "Show" jump moves it), a quarter of the way in.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = Math.max(0, Math.min(daysBetween(win.start, anchor), win.days) * dayPx - el.clientWidth / 4);
    el.scrollLeft = getComputedStyle(el).direction === 'rtl' ? -x : x;
  }, [win, dayPx, anchor]);

  /** Save an edit: the order is checked here first; a due time moves with its day; one Undo. */
  const commit = useCallback(
    (card: CardT, patch: DatesPatch) => {
      if (!Object.keys(patch).length) return false;
      if (!datesInOrder(card, patch)) {
        toast.danger(t('cd.dateOrder'));
        return false;
      }
      const body: DatesPatch & {dueAt?: string} = {...patch};
      if (patch.dueDate && card.dueAt && card.dueDate) body.dueAt = shiftDueAt(card.dueAt, daysBetween(card.dueDate, patch.dueDate));
      const undo = actions.setDates(card.id, body);
      if (undo) onUndoable(t('tl.changed'), undo);
      return Boolean(undo);
    },
    [actions, onUndoable, t, toast]
  );

  const cardById = useCallback((id: number) => data.lanes.flatMap(l => l.cards).find(c => c.id === id), [data.lanes]);
  const spanSay = (title: string, span: Span) => (span.kind === 'bar' ? t('tl.kb.now', {title, start: long(span.start), end: long(span.end)}) : t('tl.kb.day', {title, date: long(span.start)}));

  /* ---------- pointer: bars ---------- */

  const startBarDrag = (event: ReactPointerEvent<HTMLElement>, card: CardT, span: Span, edit: Edit) => {
    if (!canWrite || isTemp(card.id) || event.button !== 0) return;
    event.stopPropagation();
    const target = event.currentTarget;
    const from = event.clientX;
    const sign = rtl() ? -1 : 1;
    let moved = false;
    let delta = 0;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      const dx = (e.clientX - from) * sign;
      if (!moved && Math.abs(dx) < DRAG_SLOP) return;
      if (!moved) {
        moved = true;
        pauseBoardSync(true);
      }
      delta = Math.round(dx / dayPx);
      setHeld({cardId: card.id, edit, delta, pointer: true});
    };
    const done = (e: PointerEvent) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', done);
      target.removeEventListener('pointercancel', done);
      if (!moved) return;
      swallowClick.current = true;
      window.setTimeout(() => (swallowClick.current = false), 0);
      pauseBoardSync(false);
      setHeld(null);
      if (e.type === 'pointerup' && delta !== 0) commit(card, datesPatch(span, editSpan(span, edit, delta)));
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', done);
    target.addEventListener('pointercancel', done);
  };

  /* ---------- pointer: tray cards onto a day ---------- */

  const dayUnder = (x: number, y: number): string | null => {
    const box = scroller.current?.getBoundingClientRect();
    const head = scaleRef.current?.getBoundingClientRect();
    if (!box || !head || x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    const px = rtl() ? head.right - x : x - head.left;
    if (px < 0 || px > win.days * dayPx) return null;
    return dayAt(win, px, dayPx);
  };

  const startCarry = (event: ReactPointerEvent<HTMLElement>, card: CardT) => {
    if (!canWrite || isTemp(card.id) || event.button !== 0) return;
    const target = event.currentTarget;
    const from = {x: event.clientX, y: event.clientY};
    let moved = false;
    let day: string | null = null;
    target.setPointerCapture(event.pointerId);
    const onMove = (e: PointerEvent) => {
      if (!moved && Math.hypot(e.clientX - from.x, e.clientY - from.y) < DRAG_SLOP * 2) return;
      if (!moved) {
        moved = true;
        pauseBoardSync(true);
      }
      day = dayUnder(e.clientX, e.clientY);
      setCarry({card, x: e.clientX, y: e.clientY, day});
    };
    const done = (e: PointerEvent) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', done);
      target.removeEventListener('pointercancel', done);
      if (!moved) return;
      swallowClick.current = true;
      window.setTimeout(() => (swallowClick.current = false), 0);
      pauseBoardSync(false);
      setCarry(null);
      if (e.type === 'pointerup' && day) commit(card, scheduleOn(day));
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', done);
    target.addEventListener('pointercancel', done);
  };

  // The carried card follows the pointer (a fixed element, placed through `style`).
  useLayoutEffect(() => {
    const el = ghost.current;
    if (el && carry) el.style.transform = `translate(${carry.x + 12}px, ${carry.y + 8}px)`;
  }, [carry]);

  /* ---------- keyboard ---------- */

  const onBarKey = (event: ReactKeyboardEvent<HTMLButtonElement>, card: CardT, span: Span) => {
    if (!canWrite || isTemp(card.id)) return;
    const mine = held && !held.pointer && held.cardId === card.id ? held : null;
    if (!mine) {
      if (event.key === ' ') {
        event.preventDefault();
        pauseBoardSync(true);
        setHeld({cardId: card.id, edit: 'move', delta: 0, pointer: false});
        setAnnounce(t('tl.kb.picked', {title: card.title}));
      }
      return;
    }
    const later = rtl() ? 'ArrowLeft' : 'ArrowRight';
    const earlier = rtl() ? 'ArrowRight' : 'ArrowLeft';
    const step = event.shiftKey ? 7 : 1;
    if (event.key === later || event.key === earlier) {
      event.preventDefault();
      const next = {...mine, delta: mine.delta + (event.key === later ? step : -step)};
      setHeld(next);
      setAnnounce(spanSay(card.title, editSpan(span, next.edit, next.delta)));
    } else if ((event.key === 's' || event.key === 'e') && span.kind === 'bar') {
      event.preventDefault();
      const edit: Edit = event.key === 's' ? 'start' : 'end';
      setHeld({...mine, edit, delta: 0});
      setAnnounce(t(edit === 'start' ? 'tl.kb.editStart' : 'tl.kb.editEnd', {title: card.title}));
    } else if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      pauseBoardSync(false);
      setHeld(null);
      const next = editSpan(span, mine.edit, mine.delta);
      const saved = commit(card, datesPatch(span, next));
      setAnnounce(saved ? t('tl.kb.dropped', {what: spanSay(card.title, next)}) : t('tl.kb.cancelled', {title: card.title}));
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      pauseBoardSync(false);
      setHeld(null);
      setAnnounce(t('tl.kb.cancelled', {title: card.title}));
    }
  };
  /** Space picks a bar up on keydown: its keyup must not also "click" (open) the card. */
  const onBarKeyUp = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (canWrite && event.key === ' ') event.preventDefault();
  };
  const dropKeyboardHold = () => {
    if (held && !held.pointer) {
      pauseBoardSync(false);
      setHeld(null);
    }
  };

  const open = (card: CardT) => {
    if (swallowClick.current) return;
    onOpenCard(card);
  };

  const rangeLabel = t('tl.range', {start: long(win.start), end: long(windowEnd(win))});
  const fold = (laneId: number) =>
    setFolded(cur => {
      const next = new Set(cur);
      if (!next.delete(laneId)) next.add(laneId);
      return next;
    });

  return (
    <div className="lf-vw lf-tl-view">
      <div className="lf-tl-toolbar">
        <IconButton icon="chevron-left" label={t('tl.prev')} onClick={() => setAnchor(a => shiftAnchor(zoom, a, -1))} />
        <IconButton icon="chevron-right" label={t('tl.next')} onClick={() => setAnchor(a => shiftAnchor(zoom, a, 1))} />
        <Button variant="secondary" size="sm" onClick={() => setAnchor(today)}>
          {t('tl.today')}
        </Button>
        <h2 className="lf-tl-range" aria-live="polite">{rangeLabel}</h2>
        <div className="lf-tl-zoom" role="group" aria-label={t('tl.zoom')}>
          {ZOOMS.map(z => (
            <button key={z} type="button" className="lf-tl-zoom-btn" aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {t(`tl.zoom.${z}`)}
            </button>
          ))}
        </div>
      </div>
      {!canWrite ? (
        <Notice tone="info">{data.board.archived ? t('tl.archivedReadOnly') : t('tl.readOnly')}</Notice>
      ) : (
        <p className="lf-vw-note">{t('tl.hint')} {t('tl.keyboard')}</p>
      )}
      <div className="lf-tl-layout">
        <div className="lf-tl-scroll" ref={scroller} role="group" aria-label={t('tl.label')} data-carrying={carry ? '' : undefined}>
          <div className="lf-tl-canvas" ref={vars({'--tl-days': win.days, '--tl-day': `${dayPx}px`})} data-zoom={zoom}>
            <div className="lf-tl-head">
              <div className="lf-tl-corner">{t('tl.cards')}</div>
              <div className="lf-tl-scale" ref={scaleRef} aria-hidden="true">
                <Scale ticks={ticks.top} win={win} label={iso => (zoom === 'quarters' ? iso.slice(0, 4) : fmt(iso, {month: 'long', year: 'numeric'}))} className="lf-tl-top" />
                <Scale
                  ticks={ticks.bottom}
                  win={win}
                  label={iso => (zoom === 'weeks' ? String(Number(iso.slice(8))) : zoom === 'months' ? fmt(iso, {day: 'numeric', month: 'short'}) : fmt(iso, {month: 'short'}))}
                  className="lf-tl-bottom"
                  today={today}
                />
              </div>
            </div>
            <div className="lf-tl-body">
              <div className="lf-tl-bg" aria-hidden="true">
                {weekends.map(o => (
                  <span key={o} className="lf-tl-weekend" ref={vars({'--o': o})} />
                ))}
                {todayAt >= 0 && todayAt < win.days && <span className="lf-tl-today" ref={vars({'--o': todayAt})} />}
                {carry?.day && <span className="lf-tl-drop" ref={vars({'--o': daysBetween(win.start, carry.day)})} />}
              </div>
              {sections.length === 0 ? (
                <p className="lf-tl-empty">{t('tl.empty')}</p>
              ) : (
                sections.map(section => {
                  const isOpen = !folded.has(section.lane.id);
                  const regionId = `tl-lane-${section.lane.id}`;
                  return (
                    <section key={section.lane.id} className="lf-tl-section" aria-labelledby={`${regionId}-h`}>
                      <h3 className="lf-tl-lane" id={`${regionId}-h`}>
                        <button type="button" className="lf-tl-lane-btn" aria-expanded={isOpen} aria-controls={regionId} onClick={() => fold(section.lane.id)}>
                          <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} size={16} />
                          {section.lane.colorHex && <span className="lf-tl-lane-dot" ref={vars({'--tl-lane': section.lane.colorHex})} aria-hidden="true" />}
                          <span className="lf-tl-lane-name">{section.lane.name}</span>
                          <span className="lf-tl-count">{section.rows.length}</span>
                        </button>
                      </h3>
                      <ul id={regionId} className="lf-tl-rows" hidden={!isOpen}>
                        {isOpen &&
                          section.rows.map(({card, span}) => {
                            const live = held?.cardId === card.id ? editSpan(span, held.edit, held.delta) : span;
                            const at = placeSpan(live, win);
                            return (
                              <li key={card.id} className="lf-tl-row" data-done={card.completed ? '' : undefined}>
                                <button type="button" className="lf-tl-title" dir="auto" onClick={() => open(card)}>
                                  {card.title}
                                </button>
                                <div className="lf-tl-track">
                                  {!at && (
                                    <button
                                      type="button"
                                      className="lf-tl-jump"
                                      data-side={live.end < win.start ? 'before' : 'after'}
                                      onClick={() => setAnchor(live.start)}>
                                      <Icon name={live.end < win.start ? 'chevron-left' : 'chevron-right'} size={14} />
                                      {t('tl.jump', {date: fmt(live.start, {day: 'numeric', month: 'short', year: 'numeric'})})}
                                    </button>
                                  )}
                                  {at && (
                                    <div
                                      className="lf-tl-item"
                                      data-kind={live.kind}
                                      data-held={held?.cardId === card.id ? held.edit : undefined}
                                      data-clip-start={at.clipStart ? '' : undefined}
                                      data-clip-end={at.clipEnd ? '' : undefined}
                                      data-write={canWrite ? '' : undefined}
                                      ref={vars({'--o': at.offset, '--n': at.length})}>
                                      <button
                                        type="button"
                                        className="lf-tl-bar"
                                        dir="auto"
                                        aria-label={
                                          live.kind === 'bar'
                                            ? t('tl.barLabel', {title: card.title, start: long(live.start), end: long(live.end)})
                                            : t(live.kind === 'due' ? 'tl.dueLabel' : 'tl.startLabel', {title: card.title, date: long(live.start)})
                                        }
                                        onPointerDown={e => startBarDrag(e, card, span, 'move')}
                                        onKeyDown={e => onBarKey(e, card, span)}
                                        onKeyUp={onBarKeyUp}
                                        onBlur={dropKeyboardHold}
                                        onClick={() => open(card)}>
                                        {live.kind === 'bar' && <span className="lf-tl-bar-text">{card.title}</span>}
                                      </button>
                                      {canWrite && live.kind === 'bar' && !at.clipStart && (
                                        <span className="lf-tl-handle" data-edge="start" aria-hidden="true" onPointerDown={e => startBarDrag(e, card, span, 'start')} />
                                      )}
                                      {canWrite && live.kind === 'bar' && !at.clipEnd && (
                                        <span className="lf-tl-handle" data-edge="end" aria-hidden="true" onPointerDown={e => startBarDrag(e, card, span, 'end')} />
                                      )}
                                    </div>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                      </ul>
                    </section>
                  );
                })
              )}
            </div>
          </div>
        </div>
        <aside className="lf-tl-tray" aria-labelledby="tl-tray-h">
          <h3 className="lf-tl-tray-title" id="tl-tray-h">
            {t('tl.unscheduled')} <span className="lf-tl-count">{unscheduled.length}</span>
          </h3>
          {unscheduled.length === 0 ? (
            <p className="lf-vw-note">{t('tl.unscheduledEmpty')}</p>
          ) : (
            <>
              {canWrite && <p className="lf-vw-note">{t('tl.trayHint')}</p>}
              <ul className="lf-tl-tray-list">
                {unscheduled.map(({card, laneName}) => (
                  <li key={card.id}>
                    <button
                      type="button"
                      className="lf-tl-tray-card"
                      data-write={canWrite ? '' : undefined}
                      data-carried={carry?.card.id === card.id ? '' : undefined}
                      aria-label={t('tl.trayCard', {title: card.title, list: laneName})}
                      onPointerDown={e => startCarry(e, card)}
                      onClick={() => open(card)}>
                      <span className="lf-tl-tray-name" dir="auto">{card.title}</span>
                      <span className="lf-tl-tray-list-name" dir="auto">{laneName}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
      <LoadMoreBar lanes={data.lanes} actions={actions} />
      {carry && (
        <div className="lf-tl-ghost" ref={ghost} aria-hidden="true">
          {carry.card.title}
          {carry.day && <span className="lf-tl-ghost-day">{long(carry.day)}</span>}
        </div>
      )}
      <p className="sr-only" aria-live="assertive">
        {announce}
      </p>
    </div>
  );
}

const windowEnd = (win: Window) => {
  const end = new Date(`${win.start}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + win.days - 1);
  return end.toISOString().slice(0, 10);
};

/** One row of the scale: each stretch as wide as its days, labelled. */
function Scale({ticks, win, label, className, today}: {ticks: Tick[]; win: Window; label: (iso: string) => string; className: string; today?: string}) {
  return (
    <div className={className}>
      {ticks.map(tick => (
        <span key={tick.iso} className="lf-tl-tick" data-today={today && today >= tick.iso && daysBetween(tick.iso, today) < tick.days ? '' : undefined} ref={vars({'--o': daysBetween(win.start, tick.iso), '--n': tick.days})}>
          <span className="lf-tl-tick-label">{label(tick.iso)}</span>
        </span>
      ))}
    </div>
  );
}
