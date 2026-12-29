import {Hono} from 'hono';
import {createMiddleware} from 'hono/factory';

import {audit} from '../../platform/auth';
import {cache} from '../../platform/cache';
import {config} from '../../platform/config';
import {problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import {afterResponse} from '../after-response';
import {boardReadable} from '../board-access-via';
import {isDemoViewer, refuseDemo} from '../demo-guard';
import {buildCalendar, type FeedEvent} from '../ical';
import {linkOrigin} from '../site-origin';
import {dbLimited} from '../soft-limit';
import {newShareToken} from './board-share';
import {sha256Hex} from './public-board';

/**
 * Roadmap item 13: a person's calendar feed (docs/product/features/ical-feed.md). Mounted ONCE at `/` in `app.ts`.
 *
 *   GET    /calendar-feed            {on, createdAt, lastUsedAt}   is my feed on? (never the link: only its hash is kept)
 *   POST   /calendar-feed            turn on, or reset: returns {url} ONCE; a reset ends the old link at once
 *   DELETE /calendar-feed            turn off: the link stops working at once
 *   GET    /calendar/<token>.ics     the feed itself: public, no session, no cookie (a calendar app reads it)
 *
 * The link is a read-only capability link, the same pattern as a board's public link (routes/board-share.ts,
 * routes/public-board.ts): the token is made by `newShareToken()` (32 random bytes) and stored only as `sha256Hex()`,
 * the lookup is by that hash on a unique index, and every miss answers the same 404. It never signs anyone in, sets
 * or reads a cookie, or touches a session; it grants nothing but this one calendar.
 *
 * Own row only: the signed-in routes key every read and write on the viewer's id; there is no id in any path or body.
 * Writes refuse the read-only demo admin (D11) and are limited (`dbLimited`). The feed answers what its owner may read
 * NOW: the access rule (`boardReadable`, the same filter the account export uses) is in the query on every fetch, so
 * a workspace left or a board seat lost drops those cards at once. A suspended or deleted account gets the 404.
 *
 * A link is tied to the owner's `session_version` when it was made: every security event bumps that (password reset
 * or change, new email, sign out everywhere, suspension: platform/auth/end-access.ts), and a link from an older
 * version answers the same 404 and shows as off in Settings. A session stolen once can't keep a feed alive.
 */

/** `<43 base64url characters>.ics`: the token `newShareToken()` makes, then the extension calendar apps expect. */
export const FEED_FILE = /^([A-Za-z0-9_-]{43})\.ics$/;
export const feedUrl = (origin: string, token: string) => `${origin.replace(/\/+$/, '')}/site-api/calendar/${token}.ics`;

export const FEED_NAME = 'Lanefold: my cards';
/** Due dates from this many days ago to this many days ahead; at most this many events, soonest first. */
export const FEED_PAST_DAYS = 30;
export const FEED_AHEAD_DAYS = 365;
export const FEED_MAX_EVENTS = 500;
/** A done card stays in the feed (marked done) until this many days after its due date. */
export const FEED_DONE_DAYS = 14;
/** Feed reads per feed per minute (calendar apps read every few hours), and turn on / reset per person per hour. */
export const FEED_READS_PER_MINUTE = 60;
export const FEED_WRITES_PER_HOUR = 10;
/** Misses (malformed, unknown, ended links) per address in MISS_WINDOW_S; then 429 before any lookup. */
export const FEED_MISS_LIMIT = 20;
const MISS_WINDOW_S = 600;
const READ_WINDOW_S = 60;
/** `last_used_at` is written at most this often (a read stays a read). */
const LAST_USED_EVERY_MS = 3600_000;

const DAY_MS = 86_400_000;
const NOT_FOUND = problem('not_found', 'This calendar feed is not available.');

const noStore = createMiddleware(async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  await next();
});

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** A `@db.Date` value for "today + n days" in UTC (the card's due day is a calendar day). */
const dayFromToday = (now: number, n: number) => new Date(`${dayOf(new Date(now + n * DAY_MS))}T00:00:00.000Z`);

const stateOut = (row: {createdAt: Date; lastUsedAt: Date | null} | null) => ({
  on: row !== null,
  createdAt: row?.createdAt.toISOString() ?? null,
  lastUsedAt: row?.lastUsedAt?.toISOString() ?? null,
});

/** A row still counts only while it was made under the owner's current session version (an older one is ended). */
const live = <T extends {sessionVersion: number; user: {sessionVersion: number}}>(row: T | null): T | null =>
  row && row.sessionVersion === row.user.sessionVersion ? row : null;

/**
 * A rate-limit key segment: the value hashed with the site secret and kept to 16 hex digits (the Site Cache refuses a
 * longer hex segment as token-like, which would switch the limit off), as the public board hashes addresses. Never the
 * raw address or token hash.
 */
async function limitKey(kind: 'ip' | 'feed', value: string): Promise<string> {
  return (await sha256Hex(`${config.jwtSecret ?? ''}|ical-${kind}|${value}`)).slice(0, 16);
}

const tooMany = (c: {header: (k: string, v: string) => void; json: (b: unknown, s: 429) => Response}, wait: number, message: string) => {
  c.header('Retry-After', String(wait));
  return c.json(problem('rate_limited', message), 429);
};

export const calendarFeedRoutes = new Hono()
  .use('/calendar-feed', noStore)
  .get('/calendar-feed', withViewer, requireAuth, withDb, async c => {
    const row = await c.var.db.calendarFeed.findUnique({
      where: {userId: c.var.viewer.id!},
      select: {createdAt: true, lastUsedAt: true, sessionVersion: true, user: {select: {sessionVersion: true}}},
    });
    return c.json(stateOut(live(row)));
  })

  .post('/calendar-feed', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    if (await isDemoViewer(c)) return refuseDemo(c);
    // Counted in the database before the write, so a parallel burst cannot pass the cap (soft-limit.ts dbLimited).
    if (await dbLimited(db, userId, 'calfeed', FEED_WRITES_PER_HOUR, 3600)) {
      c.header('Retry-After', '3600');
      return c.json(problem('rate_limited', 'You changed your calendar link many times. Try again later.'), 429);
    }
    const token = newShareToken();
    const tokenHash = await sha256Hex(token);
    // The account's current session version (the link is tied to it), and whether a live link exists (then: a reset).
    const me = await db.user.findUnique({
      where: {id: userId},
      select: {sessionVersion: true, calendarFeed: {select: {sessionVersion: true}}},
    });
    if (!me) return c.json(problem('not_found', 'No such account.'), 404);
    // ONE write: a new row, or the old row with the new hash (the old link stops matching at that moment). A bump of the
    // session version between the read and this write leaves a link that is already ended: safe, never the reverse.
    const row = await db.calendarFeed.upsert({
      where: {userId},
      create: {userId, tokenHash, sessionVersion: me.sessionVersion},
      update: {tokenHash, sessionVersion: me.sessionVersion, createdAt: new Date(), lastUsedAt: null},
      select: {createdAt: true, lastUsedAt: true},
    });
    const reset = me.calendarFeed !== null && me.calendarFeed.sessionVersion === me.sessionVersion;
    await audit(db, {actorUserId: userId, action: reset ? 'calendar_feed.reset' : 'calendar_feed.create', target: ['user', userId]});
    return c.json({...stateOut(row), reset, url: feedUrl(linkOrigin(c.req.url), token)}, reset ? 200 : 201);
  })

  .delete('/calendar-feed', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    if (await isDemoViewer(c)) return refuseDemo(c);
    // Idempotent: off stays off (an ended link's row goes too). No limit: turning a link off only takes access away.
    const {count} = await db.calendarFeed.deleteMany({where: {userId}});
    if (count > 0) await audit(db, {actorUserId: userId, action: 'calendar_feed.revoke', target: ['user', userId]});
    return c.json(stateOut(null));
  });

/**
 * The feed itself, GET only. Mounted in `app.ts` BEFORE `csrf`: on a GET that middleware guards nothing and only hands
 * out its cookie, and this answer must set none (a calendar app is not a browser session). Never add a write here.
 */
export const calendarFileRoutes = new Hono()
  .get('/calendar/:file', withDb, async c => {
    // Never cached by a shared cache, never indexed, never sent on as a referrer; no cookie is read or set here.
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Robots-Tag', 'noindex, nofollow, noarchive');
    c.header('Referrer-Policy', 'no-referrer');
    const db = c.var.db;

    // The address's misses and the feed's reads so far, both from the Site Cache, in parallel and BEFORE any query
    // (approximate under a burst, like the public board's limits: a cost guard, not a security boundary).
    const match = FEED_FILE.exec(c.req.param('file'));
    const tokenHash = match ? await sha256Hex(match[1]!) : null;
    const [ip, feedKey] = await Promise.all([limitKey('ip', c.req.header('cf-connecting-ip') ?? 'local'), tokenHash ? limitKey('feed', tokenHash) : null]);
    const missKey = `icalmiss:${ip}`;
    const readKey = feedKey ? `icalread:${feedKey}` : null;
    const [misses, reads] = await Promise.all([cache.get<number>(missKey), readKey ? cache.get<number>(readKey) : null]);
    if ((misses ?? 0) >= FEED_MISS_LIMIT) return tooMany(c, MISS_WINDOW_S, 'Too many requests. Try again later.');
    if ((reads ?? 0) >= FEED_READS_PER_MINUTE) return tooMany(c, READ_WINDOW_S, 'This calendar feed was read too often. Try again in a minute.');
    const miss = async () => {
      await cache.set(missKey, (misses ?? 0) + 1, MISS_WINDOW_S);
      return c.json(NOT_FOUND, 404);
    };
    if (!tokenHash || !readKey) return miss();

    // Query 1: the link check, by the hash on its unique index; the owner must still be an active account, and the link
    // must have been made under their current session version (any security event since ends it).
    const feed = live(
      await db.calendarFeed.findFirst({
        where: {tokenHash, user: {status: 'active'}},
        select: {userId: true, lastUsedAt: true, sessionVersion: true, user: {select: {sessionVersion: true}}},
      }),
    );
    if (!feed) return miss();
    const userId = feed.userId;
    // The read is counted after the answer (one feed per person, so per token; the window starts at the first read).
    await afterResponse(c, 'calendar feed reads', () => cache.set(readKey, (reads ?? 0) + 1, READ_WINDOW_S));

    // Query 2, ONE statement: my assignments with a due date in the window, on boards I may read now (boardReadable:
    // workspace member or board seat, never another person's Inbox, private boards by seat or as owner/admin, archived
    // workspace out), the card, its list and its board not archived; a done card until FEED_DONE_DAYS after its due
    // day. Index: card_members(user_id, workspace_id, card_id), then the card by its key.
    const now = Date.now();
    const rows = await db.cardMember.findMany({
      where: {
        userId,
        card: {
          archivedAt: null,
          dueDate: {gte: dayFromToday(now, -FEED_PAST_DAYS), lte: dayFromToday(now, FEED_AHEAD_DAYS)},
          OR: [{completedAt: null}, {dueDate: {gte: dayFromToday(now, -FEED_DONE_DAYS)}}],
          lane: {archivedAt: null},
          board: {archivedAt: null, ...boardReadable(userId)},
        },
      },
      select: {
        card: {
          select: {
            id: true,
            title: true,
            dueDate: true,
            dueAt: true,
            completedAt: true,
            updatedAt: true,
            boardId: true,
            board: {select: {name: true}},
            lane: {select: {name: true}},
          },
        },
      },
      orderBy: [{card: {dueDate: 'asc'}}, {cardId: 'asc'}],
      take: FEED_MAX_EVENTS,
    });

    const origin = linkOrigin(c.req.url).replace(/\/+$/, '');
    const host = new URL(origin).host;
    const events: FeedEvent[] = rows.map(({card}) => {
      const url = `${origin}/app/b/${card.boardId}/c/${card.id}`;
      return {
        uid: `card-${card.id}@${host}`,
        title: card.title,
        location: `${card.board.name} › ${card.lane.name}`,
        url,
        dueDate: dayOf(card.dueDate!),
        dueAt: card.dueAt,
        updatedAt: card.updatedAt,
        completed: card.completedAt !== null,
      };
    });

    // When a calendar app last read it, for the owner's Settings (at most hourly, after the answer).
    if (!feed.lastUsedAt || now - feed.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
      await afterResponse(c, 'calendar feed last used', () =>
        db.calendarFeed.updateMany({where: {userId, lastUsedAt: feed.lastUsedAt}, data: {lastUsedAt: new Date(now)}}),
      );
    }

    c.header('Cache-Control', 'private, max-age=300');
    c.header('Content-Disposition', 'inline; filename="lanefold.ics"');
    return c.body(buildCalendar({name: FEED_NAME, events}), 200, {'Content-Type': 'text/calendar; charset=utf-8'});
  });
