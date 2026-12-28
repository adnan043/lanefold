import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {Outlet, useMatches, useRouterState} from '@tanstack/react-router';
import {Link, useNavigate} from './nav';
import {useEffect, useMemo, useRef, useState} from 'react';

import {useI18n, useT, type MessageKey} from '../i18n';
import {logout} from '../lib/logout';
import {useMe, useSite} from '../portal/shared';
import {browserStorage, clearAllDrafts} from './draft-store';
import {Avatar, ConfirmProvider, EmptyState, Icon, type IconName, IconButton, initials, Menu, type MenuItem, ToastProvider, UiLabels, buttonClass, useToast} from '../portal/ui';
import {lazyWithRetry} from './lazy';
import {SIDEBAR_VIEWS, useBoardView, VIEW_ICONS} from './boards/views/view-switcher';
import {GraceBanner} from './grace-banner';
import {OfflineBanner} from './offline-banner';
import {PlanLimitWatcher} from './plan-limits';
import {PreferencesSync} from './settings/sync';
import {ThemeToggle} from './settings/theme-toggle';
import {Shortcuts} from './shortcuts';
import {NotificationBell} from './notifications/bell';
import {useLiveShell} from './live';
import {TitleSetter, useWorkspace, WorkspaceProvider} from './workspace';
import {boardsQuery, guestBoardsQuery} from './queries';
import {backgroundStyle} from './boards/background';
import {BoardRowMenu} from './boards/board-menu';
import {SettingsMenu} from './settings/nav';

// Heavy, rarely used: loaded on first open, on hover/focus of the search button, or when the browser is idle.
// A failed chunk never reaches the router's error screen (`lazy.ts`): the widget just does not open.
const paletteWidget = lazyWithRetry(() => import('./palette/palette').then(m => m.AppPalette));
const shortcutsWidget = lazyWithRetry(() => import('./shortcuts-dialog').then(m => m.ShortcutsDialog));
const AppPalette = paletteWidget.Component;
const ShortcutsDialog = shortcutsWidget.Component;
const loadPalette = paletteWidget.preload;
const loadShortcutsDialog = shortcutsWidget.preload;
// The board's archived cards: off the first load, fetched on hover/focus of its link or first open, then kept mounted.
const archivedWidget = lazyWithRetry(() => import('./boards/archive-panel').then(m => m.ArchivedCardsDrawer));
const ArchivedCardsDrawer = archivedWidget.Component;
const activityWidget = lazyWithRetry(() => import('./boards/activity-panel').then(m => m.BoardActivityDrawer));
const BoardActivityDrawer = activityWidget.Component;
// The top bar's "Create" (a new board): the boards list's own dialog, fetched on hover/focus or first press.
const newBoardWidget = lazyWithRetry(() => import('./boards/board-list').then(m => m.NewBoardModal));
const NewBoardModal = newBoardWidget.Component;

type NavItem = {to: string; label: MessageKey; dock: MessageKey; icon: IconName; sidebarOnly?: boolean};

/** The product's homes (vocabulary: SPEC §1). */
const NAV: NavItem[] = [
  {to: '/my-day', label: 'nav.myDay', dock: 'dock.myDay', icon: 'calendar'},
  {to: '/boards', label: 'nav.boards', dock: 'dock.boards', icon: 'layout-kanban'},
  {to: '/members', label: 'nav.members', dock: 'nav.members', icon: 'users', sidebarOnly: true},
];

/** The open board's Dashboard and Workload views, in the sidebar; pressing the active one goes back to the board. */
function BoardViewLinks({boardId}: {boardId: number}) {
  const t = useT();
  const [view, setView] = useBoardView(useMe().data?.viewer.id ?? null, boardId);
  return (
    <>
      {SIDEBAR_VIEWS.map(v => (
        <button key={v} type="button" className="app-nav-link" title={t(`views.${v}` as 'views.board')} aria-pressed={view === v} onClick={() => setView(view === v ? 'board' : v)}>
          <Icon name={VIEW_ICONS[v]} size={18} />
          <span className="app-nav-text">{t(`views.${v}` as 'views.board')}</span>
        </button>
      ))}
    </>
  );
}

/**
 * The workspace's boards in the sidebar panel: starred first, then the rest. The same read (and cache) as the boards
 * screen, first page only unless that screen loaded more; a swatch shows the board's colour, never its photo (a full
 * photo for an 18px square would be a wasted download per board).
 */
function SidebarBoards({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const boards = useInfiniteQuery({...boardsQuery(workspaceId), enabled: workspaceId > 0, staleTime: 60_000});
  if (workspaceId <= 0 || boards.isError) return null;
  if (boards.isPending) {
    return (
      <div className="lf-panel-skel" aria-hidden="true">
        <span className="skeleton" />
        <span className="skeleton" />
        <span className="skeleton" />
      </div>
    );
  }
  const items = boards.data.pages.flatMap(page => page.items);
  const starred = items.filter(b => b.starred);
  const rest = items.filter(b => !b.starred);
  // A row is the board's link plus its ⋯ menu beside it (a button never sits inside a link).
  const row = (b: (typeof items)[number]) => (
    <div key={b.id} className="lf-panel-row">
      <Link to="/b/$boardId" params={{boardId: String(b.id)}} className="app-nav-link lf-panel-board" title={b.name} preload="intent">
        <span
          className="lf-panel-swatch"
          aria-hidden="true"
          ref={node => backgroundStyle(node, {...b, bgKind: b.bgKind === 'image' ? 'solid' : b.bgKind, bgImage: null})}
        />
        <span className="app-nav-text"><bdi>{b.name}</bdi></span>
      </Link>
      <BoardRowMenu board={b} workspaceId={workspaceId} />
    </div>
  );
  return (
    <>
      {starred.length > 0 && (
        <div className="app-nav-group">
          <p className="app-nav-label">{t('boards.starred')}</p>
          {starred.map(row)}
        </div>
      )}
      <div className="app-nav-group">
        <p className="app-nav-label">{t('nav.boards')}</p>
        {rest.map(row)}
        {items.length === 0 && <p className="lf-panel-empty">{t('boards.emptyTitle')}</p>}
      </div>
    </>
  );
}

function useScreenTitleKey(): MessageKey | undefined {
  const matches = useMatches();
  return [...matches].reverse().find(match => match.staticData.title)?.staticData.title as MessageKey | undefined;
}

/** The tab title follows the screen; after each navigation (never the first load) focus moves to the `<h1>`. */
function useNavigationFocus(title: string, siteName: string | undefined) {
  const heading = useRef<HTMLHeadingElement>(null);
  const resolved = useRouterState({select: s => s.resolvedLocation?.pathname});
  const first = useRef(true);
  // The card panel manages its own focus (open and close): skip the `<h1>` when entering or leaving it.
  const matches = useMatches();
  const panel = matches.some(match => match.staticData.keepFocus);
  const boardMatch = matches.find(match => (match.routeId as string) === '/b/$boardId');
  const onBoard = boardMatch !== undefined;
  const boardKey = boardMatch ? String((boardMatch.params as {boardId?: string}).boardId ?? '') : '';
  const wasPanel = useRef(panel);
  const lastBoard = useRef(boardKey);
  useEffect(() => {
    document.title = siteName ? `${title} · ${siteName}` : title;
  }, [title, siteName]);
  useEffect(() => {
    if (!resolved) return;
    if (first.current) {
      first.current = false;
      return;
    }
    // Card to the same board: the panel restores focus. Card to a different board: the old opener is gone, use the `<h1>`.
    const skip = panel || (wasPanel.current && onBoard && lastBoard.current === boardKey);
    wasPanel.current = panel;
    lastBoard.current = boardKey;
    if (skip) return;
    heading.current?.focus({preventScroll: true});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved]);
  return {heading, resolved};
}

/** `stay`: switching keeps the person where they are (Settings shows the new workspace's settings) instead of going to its boards. */
function WorkspaceSwitcher({stay = false}: {stay?: boolean}) {
  const t = useT();
  const navigate = useNavigate();
  const {workspaces, current, setCurrentId} = useWorkspace();
  if (!current) return null;
  const items: MenuItem[] = [
    ...(workspaces ?? []).map(w => ({
      label: w.name,
      icon: (w.id === current.id ? 'check' : 'layers') as IconName,
      onSelect: () => {
        setCurrentId(w.id);
        if (!stay) void navigate({to: '/boards'});
      },
    })),
    'separator',
    {label: t('workspace.new'), icon: 'plus', onSelect: () => void navigate({to: '/onboarding'})},
  ];
  return (
    <div className="lf-switcher">
      <Menu
        label={t('workspace.switcherLabel')}
        align="start"
        trigger={
          <>
            <span className="lf-switcher-mark" aria-hidden="true">
              {initials(current.name) || '·'}
            </span>
            <span className="lf-switcher-name" title={current.name}><bdi>{current.name}</bdi></span>
            <Icon name="chevrons-up-down" size={16} />
          </>
        }
        items={items}
      />
    </div>
  );
}

/**
 * The Lanefold shell: a fixed sidebar (an icon rail for My Day / Boards / Members / Settings, and a workspace panel
 * with the switcher, new board and the boards: sidebar.css), top bar (the screen's `<h1>`, search, account menu), a
 * bottom dock on phones, where the sidebar is a drawer with a scrim. Toasts and
 * confirmations are mounted here. It reuses the dashboard's shell classes (`app.css`) plus `lf-*` (`app.css` here).
 */
export function Root() {
  const t = useT();
  // The kit's own words (close, dismiss, month arrows...) in the user's language; the portal keeps English defaults.
  const labels = useMemo(
    () => ({
      close: t('common.close'),
      dismiss: t('common.dismiss'),
      cancel: t('common.cancel'),
      loading: t('common.loading'),
      presetColours: t('ui.presetColours'),
      previousMonth: t('ui.previousMonth'),
      nextMonth: t('ui.nextMonth'),
      previousYear: t('ui.previousYear'),
      nextYear: t('ui.nextYear'),
      optional: t('common.optional'),
    }),
    [t]
  );
  return (
    <UiLabels labels={labels}>
      <ToastProvider dismissLabel={labels.dismiss}>
        <ConfirmProvider>
          <WorkspaceProvider>
            <Shell />
          </WorkspaceProvider>
        </ConfirmProvider>
      </ToastProvider>
    </UiLabels>
  );
}

function Shell() {
  const t = useT();
  const {locale, dir} = useI18n();
  const me = useMe();
  const site = useSite();
  const navigate = useNavigate();
  const {workspaces, pending, current} = useWorkspace();
  // PERF-1: the bell is pushed while the realtime connection is up (src/app/live.ts).
  useLiveShell();
  const titleKey = useScreenTitleKey();
  const [override, setOverride] = useState<string | null>(null);
  const siteName = site.data?.site?.name;
  const title = override ?? (titleKey ? t(titleKey) : (siteName ?? ''));
  const {heading, resolved} = useNavigationFocus(title, siteName);
  const [open, setOpen] = useState(false);
  // Desktop sidebar: the icon rail is always there; the workspace panel beside it is open unless folded away with
  // its arrow (remembered in this browser). On phones the whole sidebar is the drawer and the panel always shows.
  const [panelOpen, setPanelOpen] = useState(() => {
    try {
      return window.localStorage.getItem('lf-panel') !== '0';
    } catch {
      return true;
    }
  });
  // The arrow that was pressed disappears with the panel (or appears with it): focus goes to the one that replaced it.
  const panelToggled = useRef(false);
  const togglePanel = () => {
    panelToggled.current = true;
    setPanelOpen(value => {
      try {
        window.localStorage.setItem('lf-panel', value ? '0' : '1');
      } catch {
        /* storage blocked: the choice just is not remembered */
      }
      return !value;
    });
  };
  useEffect(() => {
    if (!panelToggled.current) return;
    panelToggled.current = false;
    document.querySelector<HTMLElement>(panelOpen ? '.lf-panel-collapse' : '.lf-rail-expand')?.focus({preventScroll: true});
  }, [panelOpen]);
  const [signingOut, setSigningOut] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const archiveOpened = useRef(false);
  if (archiveOpen) archiveOpened.current = true;
  const [activityOpen, setActivityOpen] = useState(false);
  const activityOpened = useRef(false);
  if (activityOpen) activityOpened.current = true;
  const [creating, setCreating] = useState(false);
  const createOpened = useRef(false);
  if (creating) createOpened.current = true;
  const canCreate = current !== null && current !== undefined && current.role !== 'viewer';
  const routeMatches = useMatches();
  const boardParam = (routeMatches.find(m => (m.routeId as string) === '/b/$boardId')?.params as {boardId?: string} | undefined)?.boardId;
  const currentBoardId = boardParam ? Number(boardParam) : null;
  // On a board the screen title is the board header's; the sidebar stays (it is fixed, as everywhere else).
  const onBoard = currentBoardId !== null && Number.isInteger(currentBoardId);
  // Every settings screen: the panel holds the settings menu instead of the boards.
  const onSettings = routeMatches.some(m => (m.routeId as string).startsWith('/settings'));
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const paletteMounted = useRef(false);
  const shortcutsMounted = useRef(false);
  const toast = useToast();
  const [paletteLoadedTick, setPaletteLoadedTick] = useState(0);
  const paletteLoading = paletteOpen && !paletteWidget.isLoaded();
  useEffect(() => {
    if (paletteOpen && !paletteWidget.isLoaded()) void paletteWidget.load().then(() => setPaletteLoadedTick(n => n + 1));
  }, [paletteOpen]);
  void paletteLoadedTick;
  if (paletteOpen) paletteMounted.current = true;
  if (shortcutsOpen) shortcutsMounted.current = true;
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 2500));
    const handle = idle(() => {
      void loadPalette();
      void loadShortcutsDialog();
    });
    return () => (window.cancelIdleCallback ? window.cancelIdleCallback(handle) : window.clearTimeout(handle));
  }, []);
  const viewer = me.data?.viewer;
  const signedOut = viewer !== undefined && viewer.state !== 'user';

  useEffect(() => {
    if (!signedOut) return;
    const back = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
    window.location.replace(`/account/login/?next=${back}`);
  }, [signedOut]);
  useEffect(() => setOpen(false), [resolved]);
  // The page title override is NOT reset here on navigation: a child's effect runs before this one, so a board that
  // sets its name in the same commit as the route change would have it cleared at once (the title fell back to
  // "Board"). The screen that sets an override clears it itself when it unmounts (board-screen.tsx).
  useEffect(() => {
    if (!open) return;
    // The drawer is a modal-like layer on phones: move focus into it, and give it back to the menu button on Esc.
    const phone = window.matchMedia('(max-width: 960px)').matches;
    if (phone) document.querySelector<HTMLElement>('.app-sidebar .app-nav-link')?.focus({preventScroll: true});
    const onKey = (event: KeyboardEvent) => {
      // Already handled (a menu, a dialog) or a modal is on screen: that Esc is not ours.
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      setOpen(false);
      if (phone) document.querySelector<HTMLElement>('.app-menu-button')?.focus({preventScroll: true});
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  // No workspace yet: the only thing to do is make one; unless the person is a guest on someone's board (they open
  // those from the board list), or is on a board or invite page right now.
  const noWorkspace = !pending && !!workspaces && workspaces.length === 0;
  const guestBoards = useQuery({...guestBoardsQuery, enabled: noWorkspace});
  useEffect(() => {
    if (!noWorkspace || !guestBoards.isSuccess || guestBoards.data.length > 0) return;
    if (!resolved?.endsWith('/onboarding') && !resolved?.includes('/join/') && !resolved?.includes('/b/')) {
      void navigate({to: '/onboarding'});
    }
  }, [noWorkspace, guestBoards.isSuccess, guestBoards.data, resolved, navigate]);
  if (signedOut) return null;

  const name = siteName || 'Lanefold';
  const logo = site.data?.site?.logo;
  // The site dashboard, only for people with an admin screen there (the same flags its nav uses).
  const can = me.data?.abilities;
  const admin = !!(can && (can.manageUsers || can.manageRoles || can.readAudit || can.manageBilling || can.managePlans || can.readWorkspaces));
  const accountItems: MenuItem[] = [
    {label: t('nav.settings'), icon: 'settings', onSelect: () => void navigate({to: '/settings/appearance'})},
    {label: t('shortcuts.menu'), icon: 'command', onSelect: () => setShortcutsOpen(true)},
    {label: t('account.yourAccount'), icon: 'user', onSelect: () => window.location.assign('/dashboard/account')},
    ...(admin ? [{label: t('account.dashboard'), icon: 'shield', onSelect: () => window.location.assign('/dashboard/')} satisfies MenuItem] : []),
    {label: t('account.backToWebsite'), icon: 'globe', onSelect: () => window.location.assign('/')},
    'separator',
    {
      label: t('account.signOut'),
      icon: 'log-out',
      onSelect: () => {
        setSigningOut(true);
        clearAllDrafts(browserStorage());
        void logout();
      },
    },
  ];

  return (
    <div className="app-shell lf-shell" data-nav-open={open ? '' : undefined} data-panel={panelOpen ? 'open' : 'closed'} data-on-board={onBoard ? '' : undefined} data-locale={locale} dir={dir}>
      {/* A fixed sidebar in two parts: the icon rail (each home with its name under it) and the workspace panel beside
          it (switcher, new board, the boards). The arrow folds the panel away; the rail stays. */}
      <aside className="app-sidebar lf-sidebar" aria-label={t('shell.rail')}>
        <a className="app-brand lf-sidebar-brand" href="/" title={name}>
          <span className="app-brand-mark">{logo ? <img src={logo} alt="" /> : <img className="app-brand-default" src="/logo.svg" alt="" />}</span>
          <span className="app-brand-name">{name}</span>
        </a>
        <nav className="lf-rail" aria-label={t('nav.primary')}>
          {!panelOpen && (
            <button type="button" className="lf-rail-expand" aria-expanded={false} aria-controls="lf-panel" aria-label={t('nav.expandSidebar')} title={t('nav.expandSidebar')} onClick={togglePanel}>
              <Icon name="chevrons-right" size={16} />
            </button>
          )}
          {NAV.map(item => (
            <Link
              key={item.to}
              to={item.to}
              // A board is part of Boards: that home stays lit while one is open.
              className={item.to === '/boards' && onBoard ? 'lf-rail-link active' : 'lf-rail-link'}
              title={t(item.label)}
              activeOptions={{exact: false}}>
              <span className="lf-rail-icon"><Icon name={item.icon} size={20} /></span>
              <span className="lf-rail-text">{t(item.dock)}</span>
            </Link>
          ))}
          <span className="lf-rail-sep" aria-hidden="true" />
          <Link to="/settings/appearance" className={onSettings ? 'lf-rail-link lf-rail-end active' : 'lf-rail-link lf-rail-end'} title={t('nav.settings')} activeOptions={{exact: false}}>
            <span className="lf-rail-icon"><Icon name="settings" size={20} /></span>
            <span className="lf-rail-text">{t('nav.settings')}</span>
          </Link>
        </nav>
        <div className="lf-panel" id="lf-panel">
          <div className="lf-panel-head">
            <p className="lf-panel-title">{t(onSettings ? 'nav.settings' : 'nav.workspace')}</p>
            <IconButton icon="search" size="sm" label={t('shell.search')} onPointerEnter={() => void loadPalette()} onFocus={() => void loadPalette()} onClick={() => setPaletteOpen(true)} />
            <IconButton className="lf-panel-collapse" icon="chevrons-left" size="sm" label={t('nav.collapseSidebar')} aria-expanded={true} aria-controls="lf-panel" onClick={togglePanel} />
          </div>
          {onSettings ? (
            <SettingsMenu switcher={<WorkspaceSwitcher stay />} />
          ) : (
            <>
            <div className="lf-panel-switch">
              <WorkspaceSwitcher />
              {canCreate && (
                <IconButton icon="plus" size="sm" variant="secondary" label={t('boards.new')} onPointerEnter={newBoardWidget.preload} onFocus={newBoardWidget.preload} onClick={() => setCreating(true)} />
              )}
            </div>
            <nav className="app-nav lf-panel-nav" aria-label={t('nav.workspace')}>
              <div className="app-nav-group">
                <Link to="/boards" className="app-nav-link" title={t('boards.all')} activeOptions={{exact: true}}>
                  <Icon name="layers" size={18} />
                  <span className="app-nav-text">{t('boards.all')}</span>
                </Link>
              </div>
              {onBoard && currentBoardId !== null && (
                <div className="app-nav-group">
                  <p className="app-nav-label">{t('nav.board')}</p>
                  <BoardViewLinks boardId={currentBoardId} />
                  <button type="button" className="app-nav-link" title={t('bx.archive.cards')} onPointerEnter={archivedWidget.preload} onFocus={archivedWidget.preload} onClick={() => setArchiveOpen(true)}>
                    <Icon name="archive" size={18} />
                    <span className="app-nav-text">{t('bx.archive.cards')}</span>
                  </button>
                  <button type="button" className="app-nav-link" title={t('ba.title')} onPointerEnter={activityWidget.preload} onFocus={activityWidget.preload} onClick={() => setActivityOpen(true)}>
                    <Icon name="activity" size={18} />
                    <span className="app-nav-text">{t('ba.title')}</span>
                  </button>
                </div>
              )}
              {current && <SidebarBoards workspaceId={current.id} />}
            </nav>
            </>
          )}
          <div className="lf-panel-foot">
            <button type="button" className="app-nav-link" onPointerEnter={() => void loadShortcutsDialog()} onFocus={() => void loadShortcutsDialog()} onClick={() => setShortcutsOpen(true)}>
              <Icon name="command" size={18} />
              <span className="app-nav-text">{t('shortcuts.menu')}</span>
            </button>
          </div>
        </div>
      </aside>
      {archiveOpened.current && currentBoardId !== null && Number.isInteger(currentBoardId) && (
        <ArchivedCardsDrawer
          boardId={currentBoardId}
          open={archiveOpen}
          onClose={() => setArchiveOpen(false)}
          active={archiveOpen}
          onLoadError={() => {
            setArchiveOpen(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {activityOpened.current && currentBoardId !== null && Number.isInteger(currentBoardId) && (
        <BoardActivityDrawer
          boardId={currentBoardId}
          open={activityOpen}
          onClose={() => setActivityOpen(false)}
          active={activityOpen}
          onLoadError={() => {
            setActivityOpen(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      <button type="button" className="app-scrim" aria-label={t('nav.closeMenu')} tabIndex={-1} onClick={() => setOpen(false)} />

      <div className="app-main">
        <header className="app-topbar">
          <IconButton
            className="app-menu-button"
            icon={open ? 'x' : 'menu'}
            label={open ? t('nav.closeMenu') : t('nav.openMenu')}
            aria-expanded={open}
            onClick={() => setOpen(value => !value)}
          />
          <a className="app-topbar-brand" href="/" title={name}>
            {logo ? <img src={logo} alt="" /> : <img src="/logo.svg" alt="" />}
            <span>{name}</span>
          </a>
          <h1 className="app-title" ref={heading} tabIndex={-1}>
            {title}
          </h1>
          {/* Search (the palette) in the middle of the bar, and "Create" beside it, as in Trello. */}
          <div className="app-topbar-center">
            <button
              type="button"
              className="app-search"
              aria-keyshortcuts="Control+K Meta+K"
              onPointerEnter={() => void loadPalette()}
              onFocus={() => void loadPalette()}
              onClick={() => setPaletteOpen(true)}>
              {paletteLoading ? <span className="spinner" aria-hidden="true" /> : <Icon name="search" size={16} />}
              <span className="app-search-text">{t('shell.search')}</span>
              <kbd className="app-search-hint">{t('shell.searchHint')}</kbd>
            </button>
            {canCreate && (
              <button type="button" className="app-create" onPointerEnter={newBoardWidget.preload} onFocus={newBoardWidget.preload} onClick={() => setCreating(true)}>
                <Icon name="plus" size={16} />
                <span className="app-create-text">{t('shell.create')}</span>
              </button>
            )}
          </div>
          <div className="app-topbar-actions">
            <ThemeToggle />
            {viewer && <NotificationBell />}
            {viewer && (
              <Menu
                label={t('account.menu', {name: viewer.name ?? t('account.you')})}
                trigger={
                  <>
                    {signingOut ? <span className="spinner" aria-hidden="true" /> : <Avatar name={viewer.name ?? ''} size="sm" />}
                    <span className="app-viewer-name"><bdi>{signingOut ? t('account.signingOut') : viewer.name}</bdi></span>
                    <span className="app-viewer-chevron" aria-hidden="true">
                      <Icon name="chevron-down" size={16} />
                    </span>
                  </>
                }
                disabled={signingOut}
                items={accountItems}
              />
            )}
          </div>
        </header>
        <main className="app-content app-content-wide lf-content" id="main">
          {/* Inside the main column (not above the shell): a board fills exactly the window, so a strip above the
              shell pushed the board's toolbar off screen (QA-2026-12-22 bug 2). */}
          <OfflineBanner />
          <GraceBanner />
          <TitleSetter value={setOverride}>
            <Outlet />
          </TitleSetter>
        </main>
        <nav className="lf-dock" aria-label={t('shell.dock')}>
          {NAV.filter(item => !item.sidebarOnly).map(item => (
            <Link key={item.to} to={item.to} className="lf-dock-link" activeOptions={{exact: false}}>
              <Icon name={item.icon} size={20} />
              <span>{t(item.dock)}</span>
            </Link>
          ))}
          <Link to="/settings/appearance" className={onSettings ? 'lf-dock-link active' : 'lf-dock-link'} activeOptions={{exact: false}}>
            <Icon name="settings" size={20} />
            <span>{t('nav.settings')}</span>
          </Link>
        </nav>
      </div>
      <PreferencesSync />
      <Shortcuts open={shortcutsOpen} setOpen={setShortcutsOpen} openPalette={() => setPaletteOpen(true)} togglePalette={() => {
          // While the chunk loads a second press does nothing; never open over another dialog or menu.
          if (paletteLoading) return;
          if (!paletteOpen && document.querySelector('dialog[open], [role="dialog"], [role="menu"]')) return;
          setPaletteOpen(value => !value);
        }}
      />
      {paletteMounted.current && (
        <AppPalette
          open={paletteOpen}
          setOpen={setPaletteOpen}
          active={paletteOpen}
          onLoadError={() => {
            setPaletteOpen(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {createOpened.current && current && (
        <NewBoardModal
          workspaceId={current.id}
          open={creating}
          onClose={() => setCreating(false)}
          active={creating}
          onLoadError={() => {
            setCreating(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {shortcutsMounted.current && (
        <ShortcutsDialog
          open={shortcutsOpen}
          setOpen={setShortcutsOpen}
          active={shortcutsOpen}
          onLoadError={() => {
            setShortcutsOpen(false);
            toast.danger(t('shell.loadFailed'));
          }}
        />
      )}
      {paletteLoading && (
        <span className="visually-hidden" role="status">
          {t('common.loading')}
        </span>
      )}
      <PlanLimitWatcher />
    </div>
  );
}

export function NotFoundScreen() {
  const t = useT();
  return (
    <div className="app-page">
      <EmptyState
        icon="search"
        title={t('shell.notFoundTitle')}
        action={
          <Link className={buttonClass({variant: 'secondary'})} to="/boards">
            {t('boards.backToBoards')}
          </Link>
        }>
        {t('shell.notFoundBody')}
      </EmptyState>
    </div>
  );
}
