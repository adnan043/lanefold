import type {QueryClient} from '@tanstack/react-query';
import {RegionBoundary} from './region-boundary';
import {createRootRouteWithContext, createRoute, type ErrorComponentProps, lazyRouteComponent, useRouter} from '@tanstack/react-router';
import {Link, redirect} from './nav';
import {useEffect} from 'react';

import {useT} from '../i18n';
import {Button, buttonClass, EmptyState, LoadingBlock} from '../portal/ui';
import {isChunkLoadError, safeErrorLabel} from './polish';
import {todayISO} from '../portal/ui/date';
import {myDayQuery} from './my-day/queries';
import {searchParamsOf} from './search/params';
import {boardQuery, boardsQuery, workspacesQuery} from './queries';
import {NotFoundScreen, Root} from './shell';
import {BoardSkeleton} from './boards/polish';
import {withStyles} from './styles';
import {remembered} from './workspace';

/**
 * Lanefold's screens: a TanStack Router app under `/app` (basepath), served by ONE host page
 * (`src/pages/app/[...path].astro`). Each route: a literal path, `staticData.title` (a message KEY: the shell
 * translates it for the top bar and the tab), a loader that warms its queries, the screen LAZY (its code,
 * and drag and drop for a board, loads on first use). Links inside the app are `<Link>`, never `<a href>`.
 */
const warm = (...reads: Promise<unknown>[]) => Promise.all(reads.map(read => read.catch(() => undefined))).then(() => undefined);

export function RoutePending() {
  return (
    <div className="app-page">
      <LoadingBlock rows={4} />
    </div>
  );
}

export function RouteError({error, reset}: ErrorComponentProps) {
  const t = useT();
  const router = useRouter();
  // A deploy replaced the code while the app was open: only a reload helps. Anything else: try the screen
  // again. The raw message is never shown (it can carry titles or names) and only the error kind is logged.
  const stale = isChunkLoadError(error);
  useEffect(() => {
    console.error(`[app] screen failed: ${safeErrorLabel(error)}`);
  }, [error]);
  return (
    <div className="app-page" role="alert">
      <EmptyState
        icon={stale ? 'refresh' : 'alert'}
        title={stale ? t('shell.staleTitle') : t('shell.errorTitle')}
        action={
          <>
            <Button
              variant="secondary"
              icon="refresh"
              onClick={() => {
                if (stale) window.location.reload();
                else {
                  reset();
                  void router.invalidate();
                }
              }}>
              {stale ? t('common.reload') : t('common.retry')}
            </Button>{' '}
            <Link className={buttonClass({variant: 'ghost'})} to="/boards">
              {t('boards.backToBoards')}
            </Link>
          </>
        }>
        {stale ? t('shell.staleBody') : t('polish.errorBody')}
      </EmptyState>
    </div>
  );
}

const rootRoute = createRootRouteWithContext<{queryClient: QueryClient}>()({
  component: Root,
  notFoundComponent: NotFoundScreen,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({to: '/boards', replace: true});
  },
});

const boardsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/boards',
  staticData: {title: 'nav.boards'},
  loader: async ({context: {queryClient}}) => {
    // A remembered workspace: its boards load beside the workspace list, not after it (one round trip less on open).
    const known = remembered();
    const workspaces = queryClient.ensureQueryData(workspacesQuery).catch(() => null);
    if (known) {
      await Promise.all([workspaces, warm(queryClient.ensureInfiniteQueryData(boardsQuery(known)))]);
      return;
    }
    const id = (await workspaces)?.[0]?.id;
    if (id) await warm(queryClient.ensureInfiniteQueryData(boardsQuery(id)));
  },
  component: lazyRouteComponent(withStyles(() => import('./boards/board-list')), 'BoardList'),
});

const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/b/$boardId',
  staticData: {title: 'nav.board'},
  loader: ({context: {queryClient}, params}) => warm(queryClient.ensureQueryData(boardQuery(Number(params.boardId)))),
  // While the board chunk loads: the same skeleton the screen shows (its CSS is in design.css), so nothing shifts.
  pendingComponent: BoardSkeleton,
  component: lazyRouteComponent(withStyles(() => import('./boards/board-screen')), 'BoardScreen'),
});

/** The card slide-over: a child of the board, so the board stays mounted (and draggable) behind it. */
const cardRoute = createRoute({
  getParentRoute: () => boardRoute,
  path: '/c/$cardId',
  staticData: {title: 'nav.board', keepFocus: true},
  // Start the read, do not wait for it: the panel opens at once with its own loading state.
  loader: ({context: {queryClient}, params}) => {
    // use-card (upload + board-sync code) stays out of the entry chunk: it loads with the panel.
    void import('./cards/use-card').then(m => queryClient.prefetchQuery(m.cardDetailQuery(Number(params.cardId)))).catch(() => undefined);
  },
  component: lazyRouteComponent(withStyles(() => import('./cards/card-panel')), 'CardPanel'),
});

const myDayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/my-day',
  staticData: {title: 'nav.myDay'},
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(myDayQuery(todayISO()))),
  component: lazyRouteComponent(withStyles(() => import('./my-day/my-day')), 'MyDay'),
});
/** Advanced search (docs/product/features/advanced-search.md): `?q=` and `?order=` in the URL, the current workspace. */
const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  staticData: {title: 'nav.search'},
  validateSearch: (search: Record<string, unknown>) => searchParamsOf(search),
  component: lazyRouteComponent(withStyles(() => import('./search/search-screen')), 'SearchScreen'),
});
/** Chat was removed (2026-12-25): an old bookmark or email link to it lands on the boards. */
const chatRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/chat',
  beforeLoad: () => {
    throw redirect({to: '/boards', replace: true});
  },
});
const membersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/members',
  staticData: {title: 'nav.members'},
  component: lazyRouteComponent(withStyles(() => import('./members/members-screen')), 'Members'),
});
const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/join/$token',
  staticData: {title: 'nav.join'},
  component: lazyRouteComponent(withStyles(() => import('./members/join-screen')), 'JoinWorkspace'),
});
const onboardingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/onboarding',
  staticData: {title: 'nav.onboarding'},
  component: lazyRouteComponent(withStyles(() => import('./onboarding')), 'Onboarding'),
});

/** A route screen inside its own region boundary (keeps the lazy component's `preload`). */
function withRegion(region: string, Screen: any) {
  const Wrapped = () => (
    <RegionBoundary region={region}>
      <Screen />
    </RegionBoundary>
  );
  return Object.assign(Wrapped, {preload: Screen.preload});
}
const settingsRoute = (path: string, title: string, load: () => Promise<any>, name: string) =>
  createRoute({getParentRoute: () => rootRoute, path, staticData: {title}, component: withRegion('settings', lazyRouteComponent(withStyles(load), name))});
const settingsAppearanceRoute = settingsRoute('/settings/appearance', 'nav.appearance', () => import('./settings/appearance'), 'Appearance');
const settingsLanguageRoute = settingsRoute('/settings/language', 'nav.language', () => import('./settings/language'), 'Language');
const settingsWorkspaceRoute = settingsRoute('/settings/workspace', 'nav.workspaceSettings', () => import('./settings/workspace'), 'WorkspaceSettings');
const settingsBillingRoute = settingsRoute('/settings/billing', 'nav.billing', () => import('./settings/billing'), 'Billing');
const settingsAuditRoute = settingsRoute('/settings/audit', 'audit.title', () => import('./settings/audit'), 'AuditLog');
const settingsWebhooksRoute = settingsRoute('/settings/webhooks', 'webhooks.title', () => import('./settings/webhooks'), 'WebhooksSettings');
const settingsImportExportRoute = settingsRoute('/settings/import-export', 'nav.importExport', () => import('./settings/import-export'), 'ImportExport');
const settingsNotificationsRoute = settingsRoute('/settings/notifications', 'notif.title', () => import('./settings/notifications'), 'NotificationSettings');
const settingsAccountRoute = settingsRoute('/settings/account', 'nav.account', () => import('./settings/account'), 'Account');
const settingsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({to: '/settings/appearance', replace: true});
  },
});

export const routeTree = rootRoute.addChildren([indexRoute, boardsRoute, boardRoute.addChildren([cardRoute]), myDayRoute, searchRoute, chatRoute, membersRoute, joinRoute, onboardingRoute, settingsIndexRoute, settingsAppearanceRoute, settingsLanguageRoute, settingsWorkspaceRoute, settingsBillingRoute, settingsAuditRoute, settingsWebhooksRoute, settingsImportExportRoute, settingsNotificationsRoute, settingsAccountRoute]);
