import {useQuery} from '@tanstack/react-query';
import {Outlet, useParams} from '@tanstack/react-router';
import {Link, useNavigate} from '../nav';
import {lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

import {useI18n, useT} from '../../i18n';
import {Button, buttonClass, EmptyState, ErrorNote, Icon, IconButton, LoadingBlock, Notice, useConfirm, useOverlayHost, useToast} from '../../portal/ui';
import {ApiError, type CardT, type LaneT} from '../api';
import {copyCardLink} from '../cards/card-link';
import {leave, leaveAll} from '../motion';
import {boardQuery} from '../queries';
import {useBoardSync} from '../use-board-sync';
import {browserStorage, draftKey, loadDraft} from '../draft-store';
import {useSetPageTitle, useWorkspace} from '../workspace';
import type {Undoable} from './actions';
import {useBoardActions} from './actions';
import {backgroundStyle} from './background';
import {BoardCanvas} from './canvas';
import {AgingProvider} from './aging-context';
import {VotingProvider} from './voting-context';
import {MirrorsHost} from './mirrors';
import {BoardName} from './board-name';
import {BoardSkeleton, FailureBar} from './polish';
import polishCss from './polish.css?url';
import a11yCss from './a11y.css?url';
import {BulkBarHost, SelectToggle} from './bulk-host';
import {createSelection, MAX_SELECTED, SelectionContext} from './selection';
import {selectKeyCardId} from './bulk-run';
import {CardKeys} from './card-keys-host';
import {letterOf} from '../shortcut-keys';
import {storedShortcuts} from '../settings/prefs';
import type {LaneHandlers} from './lane';
import {BoardPeople} from './board-people';
import {JoinBoardButton, ShareBoardButton} from './share-board-header';
import {AccessRequestsButton, RequestAccess} from './access-request';
import {useMe} from '../../portal/shared';
import {filterToPerson} from './views/workload-logic';
import {useBoardView, ViewSwitcher} from './views/view-switcher';
import {GroupByMenu, useGroupChoice} from './swimlane-menu';
import viewsCss from './views/views.css?url';
import dashboardCss from './views/dashboard.css?url';
import trelloCss from './trello.css?url';
import coversCss from './covers.css?url';
import {cardFilter, collectFacets, countMatches, isActive, localISODate, type BoardFilter} from './filter-logic';
import {FilterBar, useBoardFilter, useCollapseEmpty} from './filter-bar';
import {BoardButtons} from '../flows/board-buttons';
import {RegionBoundary} from '../region-boundary';
import {lazyWithRetry} from '../lazy';
import {loadStyles, withStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(polishCss, a11yCss, viewsCss, dashboardCss, trelloCss, coversCss);

// The other views load when picked (a view stored for this board loads with the screen, behind a skeleton).
const TableView = lazy(withStyles(() => import('./views/table-view').then(m => ({default: m.TableView}))));
const CalendarView = lazy(withStyles(() => import('./views/calendar-view').then(m => ({default: m.CalendarView}))));
const TimelineView = lazy(withStyles(() => import('./views/timeline').then(m => ({default: m.TimelineView}))));
const DashboardView = lazy(withStyles(() => import('./views/dashboard').then(m => ({default: m.DashboardView}))));
const WorkloadView = lazy(withStyles(() => import('./views/workload').then(m => ({default: m.WorkloadView}))));
// The Board view as rows loads only once a board is grouped (swimlanes.tsx).
const Swimlanes = lazy(withStyles(() => import('./swimlanes').then(m => ({default: m.Swimlanes}))));
// Dialogs and drawers: mounted on first open (then kept, so they animate closed and return focus), fetched when the
// browser is idle after the board shows. A failed chunk never takes the board down (`lazy.ts`).
const moveCardWidget = lazyWithRetry(() => import('./move-card').then(m => m.MoveCardDialog));
const editLaneWidget = lazyWithRetry(() => import('./dialogs').then(m => m.EditLaneDialog));
const settingsWidget = lazyWithRetry(() => import('./board-settings').then(m => m.BoardSettingsDrawer));
const MoveCardDialog = moveCardWidget.Component;
const EditLaneDialog = editLaneWidget.Component;
const BoardSettingsDrawer = settingsWidget.Component;

/** True from the first render where `flag` was true: a lazy dialog stays mounted once it has been opened. */
function useOpenedOnce(flag: boolean) {
  const opened = useRef(false);
  if (flag) opened.current = true;
  return opened.current;
}

/** The board's "Undo" bar: one action at a time, gone after 8 s. Announced politely, never a toast that steals focus. */
function UndoBar({item, onDone}: {item: {label: string; undo: NonNullable<Undoable>} | null; onDone: () => void}) {
  const t = useT();
  useEffect(() => {
    if (!item) return;
    const timer = window.setTimeout(onDone, 8000);
    return () => window.clearTimeout(timer);
  }, [item, onDone]);
  const host = useOverlayHost();
  const bar = (
    <div className="lf-undo-region" role="status" aria-live="polite">
      {item && (
        <div className="lf-undo">
          <span>{item.label}</span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              item.undo.run();
              onDone();
            }}>
            {t('card.undo')}
          </Button>
          <IconButton icon="x" size="sm" label={t('common.dismiss')} className="lf-undo-close" onClick={onDone} />
        </div>
      )}
    </div>
  );
  // Inside the open card modal the body is hidden (top layer) and inert: show the bar in the modal then.
  return host ? createPortal(bar, host) : bar;
}

/** `/app/b/$boardId`: lanes and cards, drag and drop, polling sync. */
export function BoardScreen() {
  const t = useT();
  const {errorMessage} = useI18n();
  const {boardId: raw, cardId: openCardId} = useParams({strict: false}) as {boardId: string; cardId?: string};
  const boardId = Number(raw);
  const query = useQuery(boardQuery(boardId));
  const {refetch: refetchBoard} = query;
  const retryBoard = useCallback(() => void refetchBoard(), [refetchBoard]);
  const actions = useBoardActions(boardId);
  const setTitle = useSetPageTitle();
  const {setCurrentId, current: currentWorkspace} = useWorkspace();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [editLane, setEditLane] = useState<LaneT | null>(null);
  const [settings, setSettings] = useState(false);
  const [undo, setUndo] = useState<{label: string; undo: NonNullable<Undoable>} | null>(null);
  const clearUndo = useCallback(() => setUndo(null), []);
  const [moveCard, setMoveCard] = useState<CardT | null>(null);
  const meId = useMe().data?.viewer.id ?? null;
  const [view, setView] = useBoardView(meId, boardId);
  const [group, setGroup] = useGroupChoice(meId, boardId);
  const grouped = view === 'board' && group.by !== 'none';
  const [filter, setFilter] = useBoardFilter(meId, boardId);
  const clearFilter = useCallback(() => setFilter({}), [setFilter]);
  // A Dashboard or Workload number opens its cards: the Board view, filtered (the banner shows it and clears it).
  const showFiltered = useCallback((next: BoardFilter) => { setFilter(next); setView('board'); }, [setFilter, setView]);
  const [collapseEmpty, setCollapseEmpty] = useCollapseEmpty(boardId);
  // One shared predicate for the Board, Table and Calendar views. The filter only compares dates, so it is rebuilt when
  // the filter or the day changes, never on a board update: a new predicate re-renders every lane and card.
  const today = localISODate(new Date());
  const matchFn = useMemo(() => (isActive(filter) ? cardFilter(filter, new Date()) : null), [filter, today]);
  const facets = useMemo(() => collectFacets(query.data?.lanes ?? []), [query.data?.lanes]);
  const counts = useMemo(() => (matchFn ? countMatches(query.data?.lanes ?? [], matchFn) : {shown: 0, total: 0}), [matchFn, query.data?.lanes]);
  // Only the Calendar and Dashboard read a filtered copy; the Board, Table and Timeline views take `matchFn` instead, so they
  // never pay for copying every lane on each sync (the Table loads pages by the unfiltered lanes).
  const filteredData = useMemo(
    () => (view !== 'board' && view !== 'table' && view !== 'timeline' && query.data && matchFn ? {...query.data, lanes: query.data.lanes.map(l => ({...l, cards: l.cards.filter(matchFn)}))} : query.data),
    [query.data, matchFn, view]
  );
  // A write that failed never leaves an Undo bar behind.
  const failedToken = actions.failedToken;
  useEffect(() => {
    if (failedToken) setUndo(cur => (cur && cur.undo.token === failedToken ? null : cur));
  }, [failedToken]);
  // After a forced sign-in returns: reopen the lane rename that still has an unsent name (once per screen).
  const lanesLoaded = query.data?.lanes;
  const reopened = useRef(false);
  useEffect(() => {
    if (reopened.current || !lanesLoaded || !currentWorkspace) return;
    reopened.current = true;
    const found = lanesLoaded.find(l => loadDraft(browserStorage(), draftKey(currentWorkspace.id, 'lane', l.id)) !== null);
    if (found) setEditLane(found);
  }, [lanesLoaded, currentWorkspace]);
  const showUndo = useCallback((label: string, item: Undoable) => item && setUndo({label, undo: item}), []);
  // The lane/card handlers keep ONE identity for the screen's life (they read the latest values through a ref),
  // so the memoized cards do not re-render on every board update.
  const latest = useRef({actions, t, confirm, toast, errorMessage});
  latest.current = {actions, t, confirm, toast, errorMessage};
  const handlers = useMemo<Omit<LaneHandlers, 'onAddCards' | 'onLoadMore'>>(
    () => ({
      // A card opens in the slide-over panel (a child route: the board stays mounted behind it).
      onEditCard: card => void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(boardId), cardId: String(card.id)}}),
      // The card shrinks away first, then leaves the board (and the Undo toast shows).
      onArchiveCard: card =>
        void leave(document.querySelector(`.lf-card[data-card-id="${card.id}"]`)).then(() =>
          showUndo(latest.current.t('card.archivedToast'), latest.current.actions.archiveCard(card.id))
        ),
      onMoveCard: setMoveCard,
      onCopyCardLink: card =>
        void copyCardLink(boardId, card.id).then(ok => {
          if (ok) latest.current.toast.success(latest.current.t('card.linkCopied'));
          else latest.current.toast.danger(latest.current.t('card.linkCopyFailed'));
        }),
      onToggleCardDone: card => void latest.current.actions.updateCard(card.id, {completed: !card.completed}),
      onEditLane: setEditLane,
      onRenameLane: (lane, name) =>
        void latest.current.actions.updateLane(lane.id, {name}).catch(error => latest.current.toast.danger(latest.current.errorMessage(error))),
      onToggleCollapse: lane =>
        void latest.current.actions.updateLane(lane.id, {collapsed: !lane.collapsed}).catch(error => latest.current.toast.danger(latest.current.errorMessage(error))),
      onArchiveLane: lane => {
        const {t, confirm, toast, actions} = latest.current;
        void confirm({
          title: t('lane.archiveTitle', {name: lane.name}),
          body: t('lane.archiveBody'),
          confirmLabel: t('lane.archive'),
          action: async () => {
            await leave(document.querySelector(`.lf-lane[data-lane-id="${lane.id}"]`), 'inline');
            await actions.archiveLane(lane.id);
            toast.success(t('lane.archived'));
          },
        });
      },
      menu: {
        lanes: () => latest.current.actions.lanes(),
        move: (lane, index) => showUndo(latest.current.t('laneMenu.moved'), latest.current.actions.moveLane(lane.id, index)),
        copy: async (lane, name) => {
          await latest.current.actions.copyLane(lane.id, name);
          latest.current.toast.success(latest.current.t('laneMenu.copied'));
        },
        moveCards: async (lane, toLaneId) => {
          const count = await latest.current.actions.moveLaneCards(lane.id, toLaneId);
          latest.current.toast.success(latest.current.t('laneMenu.cardsMoved', {count}));
        },
        sort: async (lane, by) => {
          await latest.current.actions.sortLane(lane.id, by);
          latest.current.toast.success(latest.current.t('laneMenu.sorted'));
        },
        prefs: (lane, patch) => {
          const {t, toast, errorMessage, actions} = latest.current;
          actions.setLanePrefs(lane.id, patch).then(
            () => {
              if (patch.pinned !== undefined) toast.success(t(patch.pinned ? 'laneMenu.pinnedToast' : 'laneMenu.unpinnedToast'));
              if (patch.watching !== undefined) toast.success(t(patch.watching ? 'laneMenu.watchingToast' : 'laneMenu.unwatchedToast'));
            },
            error => toast.danger(errorMessage(error))
          );
        },
        color: (lane, hex) =>
          void latest.current.actions.updateLane(lane.id, {colorHex: hex}).catch(error => latest.current.toast.danger(latest.current.errorMessage(error))),
        archiveCards: lane => {
          const {t, confirm, toast, actions} = latest.current;
          void confirm({
            title: t('laneMenu.archiveCardsTitle', {name: lane.name}),
            body: t('laneMenu.archiveCardsBody'),
            confirmLabel: t('laneMenu.archiveCards'),
            action: async () => {
              await leaveAll(document.querySelector(`.lf-lane[data-lane-id="${lane.id}"]`), '.lf-card[data-card-id]');
              const count = await actions.archiveLaneCards(lane.id);
              toast.success(t('laneMenu.cardsArchived', {count}));
            },
          });
        },
        archiveLane: lane => handlers.onArchiveLane(lane),
      },
    }),
    [navigate, boardId, showUndo]
  );
  const data = query.data;

  // Bulk select: one store per board (state only). `order` is the on-screen card order, for Shift-click ranges.
  // Worked out only when a Shift-click asks (never on each render): the cards shown, in order.
  const orderSource = useRef({data, matchFn});
  orderSource.current = {data, matchFn};
  const selection = useMemo(
    () =>
      createSelection(() => {
        const {data: shown, matchFn: match} = orderSource.current;
        return shown?.lanes.flatMap(l => l.cards.filter(c => c.id > 0 && (!match || match(c))).map(c => c.id)) ?? [];
      }),
    [boardId] // eslint-disable-line react-hooks/exhaustive-deps
  );
  // Another view starts with nothing ticked (the bulk bar lives in the Board and Table views only).
  // Ticking cards is a flat-board tool: switching view or grouping the board ends it.
  useEffect(() => selection.reset(), [view, grouped, selection]);
  // A card that left the board (archived, moved, removed by someone else's sync) leaves the selection too.
  useEffect(() => {
    if (data) selection.prune(new Set(data.lanes.flatMap(l => l.cards.map(c => c.id))));
  }, [data, selection]);
  // Esc: first untick everything, then leave select mode (an open dialog or a text field keeps its own Esc).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !selection.get().mode) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]') || document.querySelector('dialog[open]')) return;
      if (selection.get().ids.size > 0) selection.clear();
      else selection.reset();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection]);
  // `x` on a focused card ticks or unticks it (and turns select mode on). Only where the bar exists (the board view, a
  // writer), never while typing or with a dialog or menu open, and only while single-key shortcuts are on (WCAG 2.1.4).
  const canSelect = useRef(false);
  canSelect.current = view === 'board' && !!data?.board.canWrite && !data.board.archived;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!canSelect.current || !storedShortcuts()) return;
      const id = selectKeyCardId(event, event.target as HTMLElement | null, letterOf(event));
      if (id === null || document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return;
      event.preventDefault();
      if (selection.toggle(id)) latest.current.toast.danger(latest.current.t('bulk.limit', {max: MAX_SELECTED}));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection]);

  useBoardSync(boardId, data ? {id: data.board.id, workspaceId: data.board.workspaceId, visibility: data.board.visibility, guest: data.board.guest} : null);
  useEffect(() => {
    if (data) setTitle(data.board.name);
    return () => setTitle(null);
  }, [data?.board.name, setTitle]); // eslint-disable-line react-hooks/exhaustive-deps
  // A board opened by link lives in its own workspace: make that the current one.
  useEffect(() => {
    // A guest is not a member of the board's workspace: keep their own workspace as the current one.
    if (data && !data.board.guest) setCurrentId(data.board.workspaceId);
  }, [data?.board.workspaceId, setCurrentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The dialogs' code, once the board is on screen and the browser has nothing else to do.
  const ready = !!data;
  useEffect(() => {
    if (!ready) return;
    const preload = () => {
      moveCardWidget.preload();
      editLaneWidget.preload();
      settingsWidget.preload();
    };
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(preload, {timeout: 5000});
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(preload, 2000);
    return () => window.clearTimeout(timer);
  }, [ready]);
  const moveOpened = useOpenedOnce(moveCard !== null);
  const laneOpened = useOpenedOnce(editLane !== null);
  const settingsOpened = useOpenedOnce(settings);

  const canvasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (canvasRef.current && data) backgroundStyle(canvasRef.current, data.board);
  }, [data?.board.bgKind, data?.board.bgColor1, data?.board.bgColor2, data?.board.bgAngle, data?.board.bgImage]); // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isPending) {
    return (
      <BoardSkeleton />
    );
  }
  if (query.error || !data) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    // Cannot open it (private, another workspace, or gone: the server does not say which): offer to ask for access.
    if (missing && Number.isSafeInteger(boardId) && boardId > 0) return <RequestAccess boardId={boardId} onGranted={retryBoard} />;
    return (
      <div className="app-page">
        {missing || !query.error ? (
          <EmptyState
            icon="lock"
            title={t('boards.notFoundTitle')}
            action={
              <Link to="/boards" className={buttonClass({variant: 'secondary'})}>
                {t('boards.backToBoards')}
              </Link>
            }>
            {t('boards.notFoundBody')}
          </EmptyState>
        ) : (
          <>
            <ErrorNote error={query.error} title={t('states.loadError')} />
            <Button variant="secondary" icon="refresh" pending={query.isFetching} pendingLabel={t('common.loading')} onClick={() => void query.refetch()}>
              {t('common.retry')}
            </Button>
          </>
        )}
      </div>
    );
  }

  const {board} = data;

  const archiveBoard = () =>
    void confirm({
      title: t('boards.archiveTitle', {name: board.name}),
      body: t('boards.archiveBody'),
      confirmLabel: t('boards.archive'),
      action: async () => {
        await actions.updateBoard({archived: true});
        setSettings(false);
        toast.success(t('boards.archivedToast'));
      },
    });

  return (
    <SelectionContext.Provider value={selection}>
    <div className="lf-board" ref={canvasRef} role="region" aria-label={t('boards.canvas', {name: board.name})} data-card-numbers={board.cardNumbers ? '' : undefined}>
      {/* ONE header across the board's top (Trello): name, star, privacy and views on the start side; filter, people,
          select, share and settings on the end side. A see-through dark band, so it reads on any background. */}
      <header className="lf-bh">
        <div className="lf-bh-start">
          <BoardName name={board.name} canRename={board.canAdmin && !board.archived} onRename={name => actions.updateBoard({name})} />
          <IconButton
            icon="star"
            size="sm"
            label={board.starred ? t('boards.starRemove') : t('boards.starAdd')}
            aria-pressed={board.starred}
            className={board.starred ? 'lf-star is-on' : 'lf-star'}
            onClick={() => actions.toggleStar(!board.starred)}
          />
          {/* Board watch: one fixed name, the state is aria-pressed; hidden on an archived board (it tells no one). */}
          {!board.archived && (
            <IconButton
              icon="eye"
              size="sm"
              label={t('boards.watch')}
              aria-pressed={board.watching === true}
              onClick={() => {
                const on = board.watching !== true;
                actions.setWatching(on).then(
                  () => toast.success(t(on ? 'boards.watchOn' : 'boards.watchOff')),
                  error => toast.danger(errorMessage(error))
                );
              }}
            />
          )}
          {board.visibility === 'private' && (
            <span className="lf-board-private" title={t('boards.visibility.privateHint')}>
              <Icon name="lock" size={14} />
              <span className="lf-head-label">{t('boards.visibility.private')}</span>
            </span>
          )}
          <ViewSwitcher view={view} onChange={setView} />
        </div>
        <div className="lf-bh-end">
          <FilterBar boardId={board.id} filter={filter} onChange={setFilter} labels={facets.labels} members={facets.members} canSave={!board.archived} collapseEmpty={collapseEmpty} onCollapseEmpty={setCollapseEmpty} shown={counts.shown} total={counts.total} lanes={data.lanes} />
          {view === 'board' && <GroupByMenu by={group.by} hideEmpty={group.hideEmpty} onChange={setGroup} />}
          <BoardButtons board={board} />
          {view === 'board' && !grouped && board.canWrite && !board.archived && <SelectToggle selection={selection} />}
          <div className="lf-board-members">
            <BoardPeople boardId={board.id} />
            <JoinBoardButton board={board} />
            <AccessRequestsButton board={board} />
          </div>
          {!board.archived && <ShareBoardButton board={board} />}
          {board.canAdmin && !board.archived && (
            <IconButton icon="settings" size="sm" label={t('boards.settings')} aria-haspopup="dialog" aria-expanded={settings} onClick={() => setSettings(true)} />
          )}
        </div>
      </header>
      {matchFn && (
        <div className="lf-filter-banner" role="status">
          <span>{t('filters.banner')}</span>
          <button type="button" className="lf-filter-banner-clear" onClick={clearFilter}>
            {t('filters.bannerClear')}
          </button>
        </div>
      )}
      {((view === 'board' && !grouped) || view === 'table') && <BulkBarHost boardId={board.id} lanes={data.lanes} actions={actions} selection={selection} onUndoable={showUndo} />}
      {board.archived && (
        <Notice
          tone="warning"
          action={
            board.canAdmin ? (
              <Button size="sm" variant="secondary" onClick={() => void actions.updateBoard({archived: false}).catch(error => toast.danger(errorMessage(error)))}>
                {t('boards.restore')}
              </Button>
            ) : undefined
          }>
          {t('boards.archivedNotice')}
        </Notice>
      )}
      {!board.canWrite && !board.archived && <Notice tone="info">{t('boards.readOnly')}</Notice>}
      <RegionBoundary region="board" key={grouped ? `${view}-rows` : view}>
      {/* Card aging: the board's setting, its last list (never ages) and the time, for every card below. */}
      <AgingProvider enabled={board.cardAging === true} lastLaneId={data.lanes.filter(l => l.id > 0).at(-1)?.id ?? null} rev={board.rev}>
      <VotingProvider enabled={board.voting === true}>
      <MirrorsHost boardId={board.id} data={data}>
      <Suspense fallback={<LoadingBlock rows={6} />}>
      {view === 'table' ? (
        <TableView data={data} match={matchFn} userId={meId} actions={actions} onOpenCard={handlers.onEditCard} onUndoable={showUndo} onClearFilter={clearFilter} />
      ) : view === 'timeline' ? (
        <TimelineView data={data} match={matchFn} userId={meId} actions={actions} onOpenCard={handlers.onEditCard} onUndoable={showUndo} />
      ) : view === 'calendar' ? (
        <CalendarView data={filteredData ?? data} actions={actions} onOpenCard={handlers.onEditCard} />
      ) : view === 'dashboard' ? (
        <DashboardView data={filteredData ?? data} actions={actions} onOpenCard={handlers.onEditCard} onFilter={showFiltered} onBack={() => setView('board')} />
      ) : view === 'workload' ? (
        <WorkloadView
          boardId={board.id}
          rev={board.rev}
          boardLanes={data.lanes}
          onShowPerson={userId => { setFilter(filterToPerson(filter, userId)); setView('board'); }}
          onFilter={showFiltered}
          onBack={() => setView('board')}
        />
      ) : grouped && group.by !== 'none' ? (
        <Swimlanes data={data} by={group.by} hideEmpty={group.hideEmpty} actions={actions} handlers={handlers} onUndoable={showUndo} match={matchFn} />
      ) : (
        <BoardCanvas
          data={data}
          actions={actions}
          onUndoable={showUndo}
          handlers={handlers}
          match={matchFn}
          collapseEmpty={collapseEmpty}
        />
      )}
      </Suspense>
      </MirrorsHost>
      </VotingProvider>
      </AgingProvider>
      </RegionBoundary>
      <FailureBar failure={actions.failure} onDone={actions.clearFailure} />
      <UndoBar item={undo} onDone={clearUndo} />
      {/* Card shortcuts (E, L, M, D, Space, 1-4, [ ], Shift+arrows, Enter): the focused or hovered card, or the open one. */}
      <CardKeys data={data} actions={actions} boardView={view === 'board'} grouped={grouped} openCardId={openCardId ? Number(openCardId) : null} meId={meId} match={matchFn} onOpen={handlers.onEditCard} onUndoable={showUndo} />
      <RegionBoundary region="card panel" key={openCardId ?? 'none'} onClose={() => void navigate({to: '/b/$boardId', params: {boardId: String(board.id)}})}>
        <Outlet />
      </RegionBoundary>
      {moveOpened && (
        <MoveCardDialog
          card={moveCard}
          boardId={board.id}
          workspaceId={board.workspaceId}
          lanes={data.lanes}
          actions={actions}
          onUndoable={showUndo}
          onClose={() => setMoveCard(null)}
          active={moveCard !== null}
          onLoadError={() => {
            setMoveCard(null);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {laneOpened && (
        <EditLaneDialog
          lane={editLane}
          actions={actions}
          onClose={() => setEditLane(null)}
          active={editLane !== null}
          onLoadError={() => {
            setEditLane(null);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {board.canAdmin && settingsOpened && (
        <BoardSettingsDrawer
          board={board}
          lanes={data.lanes}
          actions={actions}
          open={settings}
          onClose={() => setSettings(false)}
          onArchive={archiveBoard}
          active={settings}
          onLoadError={() => {
            setSettings(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
    </div>
    </SelectionContext.Provider>
  );
}
