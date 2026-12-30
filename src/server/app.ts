import {Hono, type Context} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {HTTPException} from 'hono/http-exception';
import {TrieRouter} from 'hono/router/trie-router';
import type {ContentfulStatusCode} from 'hono/utils/http-status';

import {isPreview} from '../platform/api';
import {adminRoutes, authRoutes, getAccess, getViewer} from '../platform/auth';
import {config} from '../platform/config';
import {getDb} from '../platform/db';
import {csrf, previewCookies, problem, sameOrigin} from '../platform/guards';
import {syncPermissions} from '../platform/permission-sync';
import {devFileRoutes} from './files';
import {authSettings} from './auth-settings';
import {billingRoutes} from './routes/billing';
import {checkoutRoutes, membershipRoutes} from './routes/checkout';
import {abilitiesFor, CATALOGUE} from './permissions';
import {accountPreflightRoutes} from './routes/account-preflight';
import {boardRoutes} from './routes/boards';
import {boardBackgroundRoutes} from './routes/board-background';
import {laneActionRoutes} from './routes/lane-actions';
import {boardExtraRoutes} from './routes/board-extras';
import {cardDetailRoutes} from './routes/card-detail';
import {cardTemplateRoutes} from './routes/card-templates';
import {boardTemplateRoutes} from './routes/board-templates';
import {cardFieldRoutes} from './routes/card-fields';
import {cardRecurrenceRoutes} from './routes/card-recurrence';
import {cardVoteRoutes} from './routes/card-votes';
import {cardLinkRoutes} from './routes/card-links';
import {cardMoveBoardRoutes} from './routes/card-move-board';
import {subCardRoutes} from './routes/sub-cards';
import {boardWorkloadRoutes} from './routes/board-workload';
import {boardMetricsRoutes} from './routes/board-metrics';
import {boardActivityRoutes} from './routes/board-activity';
import {cardBulkRoutes} from './routes/card-bulk';
import {memberRoutes} from './routes/members';
import {workspaceSettingsRoutes} from './routes/workspace-settings';
import {workspaceAuditRoutes} from './routes/workspace-audit';
import {morningDigestRoutes} from './routes/morning-digest';
import {notificationEmailRoutes} from './routes/notification-email';
import {notificationRoutes} from './routes/notifications';
import {savedFilterRoutes} from './routes/saved-filters';
import {importExportRoutes} from './routes/import-export';
import {cardImportRoutes} from './routes/card-import';
import {workspaceExportRoutes} from './routes/workspace-export';
import {exportFileRoutes} from './routes/export-files';
import {importFileRoutes} from './routes/import-files';
import {searchRoutes} from './routes/search';
import {mobileRoutes} from './mobile';
import {siteRoutes} from './routes/site';
import {boardShareRoutes} from './routes/board-share';
import {boardStaleRoutes} from './routes/board-stale';
import {boardPeopleRoutes} from './routes/board-people';
import {boardMemberRoutes} from './routes/board-members';
import {boardAccessRequestRoutes} from './routes/board-access-requests';
import {flowRoutes} from './routes/flows';
import {publicBoardRoutes} from './routes/public-board';
import {calendarFeedRoutes, calendarFileRoutes} from './routes/calendar-feed';
import {webhookRoutes} from './routes/webhooks';
import {emailSetupRoutes} from './routes/email-setup';
import {accountExportRoutes} from './routes/account-export';
import {userSearchRoutes} from './routes/user-search';
import {realtimeRoutes} from './routes/realtime';
import {liveEvents} from './live';
import {restoreLedgerRoutes} from './routes/restore-ledger';
import {adminUserIdGuard, ownNameGuard} from './upstream-guards';
import {BoardGone} from './board-rev';
import {jsonBodies} from './validation';
import {notFound} from './workspaces';

/**
 * The Site API: this site's ONLY backend, one Hono app at `/site-api/*`.
 *
 * Everything reads and writes through it: the Astro pages call it IN-PROCESS
 * (`src/server/backend.ts`), the portal and the `/account` pages call it from
 * the browser (`siteFetch` / the typed `hc` client, `src/portal/api.ts`).
 * Mounted by ONE catch-all page, `src/pages/site-api/[...path].ts`.
 *
 *   GET  /health        what this site has been given (booleans only)
 *   GET  /me            the visitor + what the UI may show them
 *   *    /auth/...      sign-up, sign-in, sessions, passwords   platform/auth/routes.ts
 *   *    /admin/...     users, roles, audit log (admins)        platform/auth/admin.ts
 *   GET  /site          the site's brand                        routes/site.ts
 *   *    /checkout/...  start and confirm a payment             routes/checkout.ts
 *   *    /memberships/... the member's memberships               routes/checkout.ts
 *   *    /mobile/v1/...  the phone app's own API, by version      mobile/ (docs/agent/mobile-api.md)
 *
 * Add a feature as a new `routes/<name>.ts` and one `.route()` line below,
 * CHAINED so `AppType` carries every route to the typed client. Errors are
 * JSON `{error, message}`. `sameOrigin` + `csrf` refuse every cross-site or
 * token-less write; keep them, with `previewCookies` before them (a webhook
 * that must accept a cross-site write gets its own app, mounted before them,
 * with its own authentication).
 */
/** Seconds a client waits before trying again while the database is unreachable. */
const RETRY_DB_SECONDS = 30;
/** The health check's database probe: bounded, and remembered briefly per isolate so a public URL cannot run up queries. */
const HEALTH_TIMEOUT_MS = 2_000;
const HEALTH_MEMO_MS = {up: 10_000, down: 2_000};
let healthMemo: {url: string; at: number; up: boolean} | null = null;

async function databaseAnswers(): Promise<boolean> {
  const url = config.databaseUrl;
  if (!url) return true; // no database configured: nothing to be down (the routes answer 503 site_database_disabled)
  const now = Date.now();
  if (healthMemo && healthMemo.url === url && now - healthMemo.at < (healthMemo.up ? HEALTH_MEMO_MS.up : HEALTH_MEMO_MS.down)) {
    return healthMemo.up;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const up = await Promise.race([
    (async () => {
      const db = getDb();
      if (!db) return false;
      await db.$queryRaw`SELECT 1 AS "up"`;
      return true;
    })().catch(() => false),
    new Promise<boolean>(resolve => (timer = setTimeout(() => resolve(false), HEALTH_TIMEOUT_MS))),
  ]);
  clearTimeout(timer);
  healthMemo = {url, at: Date.now(), up};
  return up;
}

/** The reason codes the account-deletion trigger raises (current: migration 20261203100700_account_deletion_guests_and_subscriptions). */
const DELETE_BLOCKED = {
  last_workspace_owner: 'Make someone else an owner of your shared workspaces first.',
  workspace_has_guests: 'Guests use the boards of a workspace that would be deleted with your account. Remove them from its boards first.',
  paid_workspace: 'Cancel the plan of your paid workspaces first.',
  paying_subscription: 'Cancel the plans you pay for first.',
  workspace_needs_action: 'Delete or move the boards, cards, files and messages in your workspaces first.',
} as const;
type DeleteBlocked = keyof typeof DELETE_BLOCKED;

const BUSY_PRISMA = new Set(['P2028', 'P2034']);
/** Postgres: serialization failure, deadlock, lock not available, statement or lock timeout (query_canceled). */
const BUSY_SQLSTATE = new Set(['40001', '40P01', '55P03', '57014']);
const UNREACHABLE_PRISMA = new Set(['P1001', 'P1002', 'P1008', 'P1017']);
const UNREACHABLE_KIND = new Set(['DatabaseNotReachable', 'ConnectionClosed', 'SocketTimeout', 'TooManyConnections', 'DatabaseDoesNotExist']);
const UNREACHABLE_TEXT = /socket did not open|socket stalled|can't reach database|connection terminated|ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout exceeded when trying to connect/i;

/** What a thrown error means for the answer, and words for the log that never quote a query's values. */
export function dbFailure(err: unknown): {busy: boolean; unreachable: boolean; blocked: DeleteBlocked | null; detail: string} {
  const e = (err ?? {}) as {code?: unknown; message?: unknown; meta?: {target?: unknown; driverAdapterError?: {cause?: Record<string, unknown>}}};
  const code = typeof e.code === 'string' ? e.code : '';
  const cause = e.meta?.driverAdapterError?.cause ?? {};
  const sqlState = typeof cause.originalCode === 'string' ? cause.originalCode : typeof cause.code === 'string' ? cause.code : '';
  const kind = typeof cause.kind === 'string' ? cause.kind : '';
  const message = typeof e.message === 'string' ? e.message : '';
  const raised = typeof cause.originalMessage === 'string' ? cause.originalMessage : message;
  const prefix = /\b(last_workspace_owner|workspace_has_guests|paid_workspace|paying_subscription|workspace_needs_action):/.exec(raised)?.[1] as DeleteBlocked | undefined;
  const blocked = prefix && (sqlState === 'P0001' || /\bP0001\b/.test(message)) ? prefix : null;
  const isPrisma = /^P\d{4}$/.test(code);
  const target = e.meta?.target;
  const detail = isPrisma
    ? `prisma ${code}${sqlState ? ` (${sqlState}${kind && kind !== 'postgres' ? ` ${kind}` : ''})` : kind ? ` (${kind})` : ''}${
        Array.isArray(target) ? ` on ${target.filter(t => typeof t === 'string').join(',')}` : ''
      }`
    : message.slice(0, 300);
  return {
    busy: BUSY_PRISMA.has(code) || BUSY_SQLSTATE.has(sqlState) || kind === 'TransactionWriteConflict',
    unreachable: UNREACHABLE_PRISMA.has(code) || UNREACHABLE_KIND.has(kind) || (!isPrisma || code === 'P2010' ? UNREACHABLE_TEXT.test(message) : false),
    blocked,
    detail,
  };
}

/**
 * The request path for a log line, without secrets: a public board's share token (`/public/boards/<token>`, `/b/<token>`),
 * a calendar feed's (`/calendar/<token>.ics`) and any other token-like segment (long, not a number) become `:token` (OPS-13).
 */
export function redactPath(path: string): string {
  return path
    .split('/')
    .map((part, i, all) => {
      const prev = all[i - 1];
      if (part && (prev === 'b' || prev === 'calendar' || (prev === 'boards' && all[i - 2] === 'public'))) return ':token';
      // Route words (`access-requests`) have no digits; tokens and ids of 16+ characters mix letters and digits.
      return part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part) ? ':token' : part;
    })
    .join('/');
}

/** Which methods each route path answers, built once per isolate from the app's own routes (middleware excluded). */
let routesByMethod: {router: TrieRouter<true>; methods: string[]} | null = null;

/**
 * No handler answered. A path that exists for other methods is a 405 with `Allow` (RFC 9110 §15.5.6), so a client can
 * tell "wrong method" from "wrong URL" (API-7); anything else is the API's 404.
 */
function noRoute(c: Context): Response {
  if (!routesByMethod) {
    const router = new TrieRouter<true>();
    const methods = new Set<string>();
    for (const r of app.routes) {
      if (r.method === 'ALL') continue;
      router.add(r.method, r.path, true);
      methods.add(r.method);
    }
    routesByMethod = {router, methods: [...methods]};
  }
  const {router, methods} = routesByMethod;
  const allowed = methods.filter(m => router.match(m, c.req.path)[0].length > 0);
  if (allowed.length === 0) return c.json(problem('not_found', 'No such Site API route.'), 404);
  if (allowed.includes('GET')) allowed.push('HEAD');
  c.header('Allow', allowed.sort().join(', '));
  return c.json(problem('method_not_allowed', `This address answers ${allowed.join(', ')} only.`), 405);
}

export const app = new Hono()
  .basePath('/site-api')
  // The editor Preview only: auth cookies carried in headers (its gateway drops cookies).
  .use(previewCookies)
  .use(sameOrigin)
  // The Buy button posts here as a plain form too (no JavaScript): BEFORE `csrf`, with its own
  // `formCsrf` (the token, or a same-origin form post). Keep it here (docs/agent/payments.md).
  .route('/checkout', checkoutRoutes)
  // Dev only (no Site Key on this machine): the stand-in for the platform's upload URL; refuses everything otherwise.
  .route('/dev-files', devFileRoutes)
  // The realtime token (PERF-1): the platform's browser helper posts it with no CSRF header; `formCsrf` on the route
  // stands in for `csrf`. It writes nothing. Known template defect: `formCsrf` refuses the helper's request (not a form),
  // so the app polls until the template is fixed (docs/audit/upstream-issues.md Issue 6).
  .route('/', realtimeRoutes)
  // A person's calendar feed (`GET /calendar/<token>.ics`, routes/calendar-feed.ts): GET only, read by calendar apps,
  // so before `csrf`, whose GET pass only sets its cookie; the feed answers with none. It writes nothing.
  .route('/', calendarFileRoutes)
  .use(csrf)
  // No route here takes a big body; uploads never pass through the Worker.
  .use(bodyLimit({maxSize: 64 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)}))
  // Every body after this point is JSON: any other type is a 415, never read as `{}` and filled with defaults (API-3).
  .use(jsonBodies)
  // New catalogue codenames reach the `permissions` table (once per isolate; no migration).
  .use(syncPermissions(CATALOGUE))
  // What a write changed (a board, someone's bell) is published to the browsers after the answer (PERF-1).
  .use(liveEvents)

  // `ok` is false (503) when the database is configured but does not answer: an uptime monitor sees an outage (OPS-4).
  .get('/health', async c => {
    const databaseUp = await databaseAnswers();
    c.header('Cache-Control', 'no-store');
    if (!databaseUp) c.header('Retry-After', String(RETRY_DB_SECONDS));
    return c.json(
      {
        ok: databaseUp,
        preview: isPreview(),
        database: Boolean(config.databaseUrl),
        databaseUp,
        auth: Boolean(config.jwtSecret && config.databaseUrl),
        siteKey: Boolean(config.siteKey),
      },
      databaseUp ? 200 : 503
    );
  })

  // `abilities` only decides what the UI SHOWS; every guarded route checks again.
  .get('/me', async c => {
    const [viewer, access] = await Promise.all([getViewer(c.req.raw), getAccess(c.req.raw)]);
    c.header('Cache-Control', 'private, no-store');
    // One flag per catalogue entry with an `ability` (src/server/permissions.ts).
    const abilities = abilitiesFor(new Set(access.permissions));
    return c.json({viewer, roles: access.roles, abilities});
  })

  // API-6: two inputs the managed routes answer with a 500, refused here first (upstream-guards.ts; reported upstream).
  .use('/auth/me', ownNameGuard)
  .use('/admin/users/:id', adminUserIdGuard)
  .use('/admin/users/:id/*', adminUserIdGuard)
  .route('/auth', authRoutes(authSettings))
  .route('/admin', adminRoutes)
  .route('/site', siteRoutes)
  .route('/', emailSetupRoutes)
  .route('/memberships', membershipRoutes)
  .route('/', boardRoutes)
  .route('/', laneActionRoutes)
  .route('/', boardExtraRoutes)
  .route('/', boardBackgroundRoutes)
  .route('/', cardDetailRoutes)
  .route('/', cardTemplateRoutes)
  .route('/', boardTemplateRoutes)
  .route('/', cardFieldRoutes)
  .route('/', cardRecurrenceRoutes)
  .route('/', cardVoteRoutes)
  .route('/', cardLinkRoutes)
  .route('/', cardMoveBoardRoutes)
  .route('/', subCardRoutes)
  .route('/', cardBulkRoutes)
  .route('/', boardWorkloadRoutes)
  .route('/', boardMetricsRoutes)
  .route('/', boardActivityRoutes)
  .route('/', billingRoutes)
  .route('/', memberRoutes)
  .route('/', workspaceSettingsRoutes)
  .route('/', workspaceAuditRoutes)
  .route('/', notificationRoutes)
  .route('/', notificationEmailRoutes)
  .route('/', morningDigestRoutes)
  .route('/', searchRoutes)
  .route('/', savedFilterRoutes)
  .route('/', userSearchRoutes)
  .route('/', restoreLedgerRoutes)
  .route('/', importExportRoutes)
  .route('/', cardImportRoutes)
  .route('/', workspaceExportRoutes)
  .route('/', exportFileRoutes)
  .route('/', importFileRoutes)
  .route('/', accountPreflightRoutes)
  .route('/', accountExportRoutes)
  .route('/', boardShareRoutes)
  .route('/', boardStaleRoutes)
  .route('/', boardPeopleRoutes)
  .route('/', boardMemberRoutes)
  .route('/', boardAccessRequestRoutes)
  .route('/', flowRoutes)
  .route('/', publicBoardRoutes)
  .route('/', calendarFeedRoutes)
  .route('/', webhookRoutes)
  // The phone app's own routes, one folder per API version (src/server/mobile/). Keep this line.
  .route('/mobile', mobileRoutes)

  .notFound(noRoute)
  .onError((err, c) => {
    const route = `${c.req.method} ${redactPath(c.req.path)}`;
    const ray = c.req.header('cf-ray');
    const where = ray ? `${route} [${ray}]` : route;
    // A body the validator could not read (malformed or empty JSON) and Hono's other client errors: the caller's
    // mistake, a 4xx in the API's own format, never a 500 (API-1).
    if (err instanceof HTTPException && err.status >= 400 && err.status < 500) {
      const json = /json/i.test(err.message);
      return c.json(
        problem('invalid_input', json ? 'The request body is not valid JSON.' : 'The request is not valid.'),
        err.status as ContentfulStatusCode
      );
    }
    // A board deleted while a write was on its way (board-rev.ts): the same 404 as a board that never existed (CODE-4).
    if (err instanceof BoardGone) return notFound(c, 'board');
    const failure = dbFailure(err);
    // A blocked account deletion (the users trigger refuses it): the reason, not a 500 (MAP-15 / REQ-3).
    if (failure.blocked) return c.json(problem(failure.blocked, DELETE_BLOCKED[failure.blocked]), 409);
    // Too many writes queued on one row (Prisma's transaction wait or time ran out, a serialization or lock failure):
    // retryable, so 503 with Retry-After, never a 500 (API-4 / DATA-2).
    if (failure.busy) {
      console.warn(`site-api ${where} 503 busy: ${failure.detail}`);
      c.header('Retry-After', '1');
      return c.json(problem('busy', 'Many changes are arriving at once. Try again in a moment.'), 503);
    }
    // The database cannot be reached: an outage, not a bug (OPS-4).
    if (failure.unreachable) {
      console.error(`site-api ${where} 503 site_database_unavailable: ${failure.detail}`);
      c.header('Retry-After', String(RETRY_DB_SECONDS));
      return c.json(problem('site_database_unavailable', 'The site cannot reach its database right now. Try again in a minute.'), 503);
    }
    // The log line names the method, the path with tokens taken out (a public share link is a bearer secret, OPS-13)
    // and the error's code: never a query's values (an email in a unique-constraint error).
    console.error(`site-api ${where} 500: ${failure.detail}`);
    return c.json(problem('internal_error', 'Something went wrong.'), 500);
  });

export type AppType = typeof app;
