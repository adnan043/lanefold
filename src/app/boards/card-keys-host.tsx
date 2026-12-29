import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

import {useI18n} from '../../i18n';
import {useOverlayHost, useToast} from '../../portal/ui';
import type {BoardData, CardT} from '../api';
import {findCard} from '../board-state';
import {cardDetailQuery, type DetailT, useCardActions} from '../cards/use-card';
import {storedShortcuts} from '../settings/prefs';
import {letterOf} from '../shortcut-keys';
import type {BoardActions, Undoable} from './actions';
import {assignToggle, cardCommand, type CardCommand, gateCommand, isControl, isTyping, laneStep, pickCard, priorityFor, reorderStep, resolveCardKey} from './card-keys';
import {pressQuickTarget, setQuickAction} from './quick-action';

type Props = {
  data: BoardData;
  actions: BoardActions;
  /** The Board view (swimlanes included) takes keys for the focused or hovered card; other views only in the open panel. */
  boardView: boolean;
  /** The Board view is grouped into swimlanes (its lists show in saved order, pinned lists not first). */
  grouped: boolean;
  /** The card open in the panel (route param), or null. */
  openCardId: number | null;
  meId: number | null;
  match: ((card: CardT) => boolean) | null;
  onOpen: (card: CardT) => void;
  onUndoable: (label: string, undo: Undoable) => void;
};

const OVERLAY = 'dialog[open], [role="dialog"], [role="menu"]';
const OVERLAY_IN_PANEL = 'dialog[open]:not(.cd-dialog), [role="dialog"], [role="menu"]';
/** At most one "you can only view" note this often. */
const NOTE_EVERY_MS = 5000;
/** How long a moved card waits to be drawn in its new place before it gets the focus back. */
const FOCUS_WAIT_MS = 1500;
/** How long Space trusts its own last assign over the card face (the face catches up with the next board sync). */
const ASSIGN_MEMORY_MS = 15_000;

/** A moved card to focus once the board has drawn it at `laneId` / `index`, inside `scope` (its swimlane row) if set. */
type PendingFocus = {cardId: number; laneId: number; index: number; scope: Element | null; until: number};

/**
 * Card-level keyboard shortcuts (docs/product/features/card-shortcuts.md): ONE document listener for the board screen.
 * Which card: on the Board view the card holding the focus, else the one under the pointer; with the card panel open,
 * that card. The rules (which key, when to leave it alone, where a move goes) are pure: card-keys.ts. Every change goes
 * through the existing board / card actions (no new route), offers Undo, and moves are announced like drag moves.
 */
export function CardKeys(props: Props) {
  const {t, errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const cardActions = useCardActions(props.data.board.id, props.openCardId ?? 0);
  const host = useOverlayHost();
  const [said, setSaid] = useState('');
  const noteAt = useRef(0);
  const live = useRef({props, t, errorMessage, toast, queryClient, cardActions});
  live.current = {props, t, errorMessage, toast, queryClient, cardActions};
  const pendingFocus = useRef<PendingFocus | null>(null);

  // A card moved by a key gets the focus back once the board has drawn it in its new place (this commit's DOM), so the
  // next key acts on it again and never on whatever card now sits under the pointer.
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (Date.now() > pending.until) {
      pendingFocus.current = null;
      return;
    }
    const at = findCard(props.data.lanes, pending.cardId);
    if (!at || at.laneId !== pending.laneId || at.index !== pending.index) return;
    pendingFocus.current = null;
    let tries = 0;
    const apply = () => {
      const scope = pending.scope?.isConnected ? pending.scope : document;
      const el = scope.querySelector<HTMLElement>(`li[data-card-id="${pending.cardId}"]`) ?? document.querySelector<HTMLElement>(`.lf-board li[data-card-id="${pending.cardId}"]`);
      if (el) el.focus();
      // Drawn a moment later (a lazy part of the board): look again for a few frames.
      else if (++tries < 10) requestAnimationFrame(apply);
    };
    apply();
  }, [props.data]);

  useEffect(() => {
    let frame = 0;
    /** When `g` was last pressed: the next key within 1.5 s finishes a "g then letter" chord (shortcuts.tsx), never a card key. */
    let gAt = 0;
    /** Cards with a priority or assign write from a key still on its way: their keys wait (the state they read is old). */
    const busy = new Set<number>();
    /** My last assign / unassign by Space per card, until the card face shows it (the bulk write is not optimistic). */
    const assigned = new Map<number, {on: boolean; at: number}>();
    /** Polite, and said again even when the text is the same as last time. */
    const announce = (text: string) => {
      setSaid('');
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setSaid(text));
    };

    const run = (command: CardCommand, cardId: number, inPanel: boolean, cardEl: HTMLElement | null) => {
      const {props: p, t, errorMessage, toast, queryClient, cardActions} = live.current;
      // The cache as it is NOW (a write a moment ago is in it), not the last render's copy.
      const lanes = queryClient.getQueryData<BoardData>(['board', p.data.board.id])?.lanes ?? p.data.lanes;
      const at = findCard(lanes, cardId);
      const card = at ? lanes.find(l => l.id === at.laneId)!.cards[at.index]! : null;
      const detail = inPanel ? queryClient.getQueryData<DetailT>(['card', cardId]) : undefined;
      const fail = (error: unknown) => toast.danger(errorMessage(error));
      const hold = <T,>(work: Promise<T>): Promise<T> => {
        busy.add(cardId);
        return work.finally(() => busy.delete(cardId));
      };
      if (busy.has(cardId) && (command.kind === 'priority' || command.kind === 'assign')) return;
      /** The board shows its Undo bar; in the panel, a toast with Undo (the panel's pattern for move and archive). */
      const offerUndo = (label: string, undo: NonNullable<Undoable>) => {
        if (inPanel) toast.success(label, {action: {label: t('card.undo'), onSelect: undo.run}});
        else p.onUndoable(label, undo);
      };

      switch (command.kind) {
        case 'open':
          if (card) p.onOpen(card);
          return;
        case 'quick':
          if (inPanel) pressQuickTarget(command.target);
          else if (card) {
            setQuickAction(card.id, command.target);
            p.onOpen(card);
          }
          return;
        case 'priority': {
          if (inPanel) {
            // The panel's own write (what its Priority field sends), so an archived card behaves as the field does.
            if (!detail) return;
            const before = detail.card.priority;
            const next = priorityFor(before, command.level);
            hold(cardActions.patchDetails({priority: next})).then(
              () => offerUndo(priorityLabel(t, next), {token: {}, run: () => void cardActions.patchDetails({priority: before}).catch(fail)}),
              fail
            );
            return;
          }
          if (!card) return;
          const before = card.priority;
          const next = priorityFor(before, command.level);
          // Shown at once; the Undo is offered once it is saved (a failed save puts it back and says why).
          void hold(p.actions.updateCard(card.id, {priority: next})).then(saved => {
            if (saved) offerUndo(priorityLabel(t, next), {token: {}, run: () => void p.actions.updateCard(card.id, {priority: before})});
          });
          return;
        }
        case 'assign': {
          // Board only (in the panel Space scrolls: card-keys.ts).
          const me = p.meId;
          if (inPanel || !card || me === null) return;
          const mine = assigned.get(card.id);
          const known = mine && Date.now() - mine.at < ASSIGN_MEMORY_MS ? (mine.on ? 'unassign' : 'assign') : assignToggle(card.members, card.memberCount, me);
          // The face lists only the first few people: when it cannot tell, the card's own list does.
          const decide =
            known === 'unknown'
              ? queryClient.fetchQuery(cardDetailQuery(card.id)).then(d => (d.members.some(m => m.id === me) ? 'unassign' : 'assign'))
              : Promise.resolve(known);
          // The bulk bar's write for one card: the server answers the exact inverse for Undo.
          hold(decide.then(action => p.actions.bulkCards([card.id], {action, userId: me}).then(answer => ({action, answer}))))
            .then(({action, answer}) => {
              assigned.set(card.id, {on: action === 'assign', at: Date.now()});
              if (answer.changed === 0) return;
              const label = t(action === 'assign' ? 'cardKeys.assigned' : 'cardKeys.unassigned');
              const steps = answer.undo;
              if (steps?.length) {
                offerUndo(label, {
                  token: {},
                  run: () => {
                    assigned.delete(card.id);
                    void p.actions.undoBulk(steps).then(result => result.failed && fail(result.failed));
                  },
                });
              } else toast.success(label);
            })
            .catch(fail);
          return;
        }
        case 'lane':
        case 'reorder': {
          if (!card) return;
          const place =
            command.kind === 'lane'
              ? laneStep(lanes, laneOrder(p), card.id, command.step, folded)
              : reorderStep(lanes, card.id, command.step, visibleNear(card.id, cardEl, p.match, lanes));
          if (!place) {
            announce(t('cardKeys.cannotMove'));
            return;
          }
          const undo = p.actions.moveCard(card.id, place.laneId, place.index);
          if (!undo) return;
          offerUndo(t('polish.cardMoved'), undo);
          // Said like a drag move: the card, its list, its place.
          const now = queryClient.getQueryData<BoardData>(['board', p.data.board.id])?.lanes ?? lanes;
          const there = findCard(now, card.id);
          const lane = there && now.find(l => l.id === there.laneId);
          if (lane) announce(t('dnd.movedCard', {title: card.title, lane: lane.name, position: there.index + 1, total: lane.cards.length}));
          // On the board the moved card takes the focus (focused or hovered before), so the next key moves it again; in
          // its own swimlane row when the board is grouped (a card can show in several rows).
          if (!inPanel) pendingFocus.current = {cardId: card.id, laneId: place.laneId, index: place.index, scope: cardEl?.closest('.lf-swim-row') ?? null, until: Date.now() + FOCUS_WAIT_MS};
          return;
        }
      }
    };

    const onKey = (event: KeyboardEvent) => {
      const {props: p, t, toast} = live.current;
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      const chord = gAt > 0 && Date.now() - gAt < 1500;
      if (plain && !event.repeat) gAt = letterOf(event) === 'g' ? Date.now() : 0;
      const target = event.target instanceof HTMLElement ? event.target : null;
      // Cheap checks first: most key presses (typing, other keys) never touch the page.
      if (isTyping(target) || !cardCommand(event)) return;
      const panelEl = document.querySelector('dialog.cd-dialog[open]');
      const inPanel = panelEl !== null;
      if (inPanel ? p.openCardId === null || !target || !panelEl.contains(target) : !p.boardView) return;
      // Board: the focused card, else the one under the pointer while the focus is nowhere in particular.
      const neutral = !target || target === document.body || target === document.documentElement || target.matches('.lf-board');
      const cardEl = inPanel
        ? null
        : pickCard(target?.closest<HTMLElement>('.lf-board li[data-card-id]') ?? null, neutral, document.querySelector<HTMLElement>('.lf-board li[data-card-id]:hover'));
      const command = resolveCardKey(event, {
        enabled: storedShortcuts(),
        typing: isTyping(target),
        overlay: document.querySelector(inPanel ? OVERLAY_IN_PANEL : OVERLAY) !== null,
        dragging: document.querySelector('[data-dragging]') !== null,
        onControl: !!target && target !== cardEl && isControl(target),
        panel: inPanel,
        chord,
      });
      if (!command) return;
      const cardId = inPanel ? p.openCardId! : Number(cardEl?.getAttribute('data-card-id'));
      if (!Number.isSafeInteger(cardId) || cardId <= 0) return;
      const board = p.data.board;
      const detail = inPanel ? live.current.queryClient.getQueryData<DetailT>(['card', cardId]) : undefined;
      const canWrite = board.canWrite && !board.archived && (detail?.canWrite ?? true);
      if (gateCommand(command, canWrite) === 'view-only') {
        // The key keeps its own job (Space scrolls, Shift+arrows select); a write key says once why nothing changed.
        if (command.kind !== 'assign' && Date.now() - noteAt.current > NOTE_EVERY_MS) {
          noteAt.current = Date.now();
          toast.info(t(board.archived ? 'boards.archivedNotice' : 'boards.readOnly'));
        }
        return;
      }
      event.preventDefault();
      run(command, cardId, inPanel, cardEl);
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      cancelAnimationFrame(frame);
    };
  }, []);

  const region = (
    <span className="visually-hidden" role="status" aria-live="polite">
      {said}
    </span>
  );
  // Inside the open card modal the board is inert: the region lives in the modal then (as the Undo bar does).
  return host ? createPortal(region, host) : region;
}

function priorityLabel(t: ReturnType<typeof useI18n>['t'], priority: string): string {
  return priority === 'none' ? t('cardKeys.priorityCleared') : t('cardKeys.prioritySet', {level: t(`card.priority.${priority}` as 'card.priority.low')});
}

/** A list folded on screen (the person's own fold, or "collapse empty lists" with a filter): `[` `]` pass it by. */
function folded(laneId: number): boolean {
  return document.querySelector(`.lf-lane[data-lane-id="${laneId}"][data-collapsed]`) !== null;
}

/** The lists in the order on screen: pinned lists first on the plain board (canvas.tsx), saved order in swimlanes. */
function laneOrder(p: Props): number[] {
  const lanes = p.data.lanes;
  const shown = !p.grouped && lanes.some(l => l.pinned) ? [...lanes.filter(l => l.pinned), ...lanes.filter(l => !l.pinned)] : lanes;
  return shown.map(l => l.id);
}

/**
 * The cards the person sees next to this one: the ones drawn in the same list on screen (a filter or a swimlane row
 * hides others). With no board drawn (the panel over another view), the board filter decides.
 */
function visibleNear(cardId: number, cardEl: HTMLElement | null, match: ((card: CardT) => boolean) | null, lanes: BoardData['lanes']): (id: number) => boolean {
  const el = cardEl ?? document.querySelector<HTMLElement>(`.lf-board li[data-card-id="${cardId}"]`);
  const list = el?.parentElement;
  if (list) {
    const ids = new Set([...list.children].map(child => Number(child.getAttribute('data-card-id'))));
    return id => ids.has(id);
  }
  if (!match) return () => true;
  const shown = new Set(lanes.flatMap(l => l.cards.filter(match).map(c => c.id)));
  return id => shown.has(id);
}
