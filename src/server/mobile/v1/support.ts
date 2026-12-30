import type {Context} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import type {PrismaClient} from '../../../generated/prisma/client';
import {problem} from '../../../platform/guards';
import type {MobileEnv} from '../../../platform/mobile-api';
import type {Viewer} from '../../../platform/types';
import type {Parsed} from '../../services/card-detail';
import type {SiteReq} from '../../services/request';
import {invalid, isDemoViewer, type NameRef, refuseDemo, textField, tokenClientLimited} from '../../services/token-clients';

/**
 * What every v1 route shares: the per-person rate limits, the demo refusal on writes, input helpers that answer the
 * website's `422 invalid_input` shape, and reading a website service's answer to give this version's own shape.
 *
 * A route is `withViewer, requireAuth, withDb, reading | writing, <validator>, handler`. The handler calls the shared
 * service (`src/server/services/`), which decides access itself exactly as the website's route does, and maps the
 * answer: a refusal (4xx) is passed on as it is (`{error, message}`, the website's words), a success is reshaped.
 */
export type V1Env = MobileEnv & {Variables: {viewer: Viewer; db: PrismaClient}};

/**
 * This request as the services take it. A v1 request carries everything a service reads (the viewer, the database,
 * the request and `waitUntil`) plus `appClient`; only Hono's `set` typing differs (it would also accept `appClient`).
 */
export const site = (c: Context<V1Env>): SiteReq => c as unknown as SiteReq;

const tooMany = (c: Context) => {
  c.header('Retry-After', '60');
  return c.json(problem('rate_limited', 'Too many requests. Wait a minute and try again.'), 429);
};

/** A read: 120 a minute per person. */
export const reading = createMiddleware<V1Env>(async (c, next) => {
  if (await tokenClientLimited(c.var.db, c.var.viewer.id!, 'read')) return tooMany(c);
  await next();
});

/** A write: never the store's read-only demo admin (D11, before anything is counted), 60 a minute per person. */
export const writing = createMiddleware<V1Env>(async (c, next) => {
  if (await isDemoViewer(c)) return refuseDemo(c);
  if (await tokenClientLimited(c.var.db, c.var.viewer.id!, 'write')) return tooMany(c);
  await next();
});

/** A JSON object body checked by `parse` (the website's `body()` validator, with its 422 answer). */
export const jsonBody = <T>(parse: (v: Record<string, unknown>) => Parsed<T>) =>
  validator('json', (value, c) => {
    const v = value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    if (!v) return invalid(c, {});
    const result = parse(v);
    return result.ok ? result.value : invalid(c, result.errors);
  });

/** `?after=&limit=` of a list: `after` an opaque cursor (at most 200 characters), `limit` 1 to `max` (default `max`). */
export const pageQuery = (max: number) =>
  validator('query', (value, c) => {
    const after = typeof value.after === 'string' ? value.after : '';
    const raw = typeof value.limit === 'string' ? value.limit : '';
    const limit = raw === '' ? max : /^\d{1,3}$/.test(raw) ? Number(raw) : NaN;
    if (after.length > 200) return invalid(c, {after: {code: 'invalid', message: 'Start again from the first page.'}});
    if (!(limit >= 1 && limit <= max)) return invalid(c, {limit: {code: 'out_of_range', message: `Use a whole number from 1 to ${max}.`}});
    return {after, limit};
  });

/** An id, or a name of 1 to 200 characters (what a list, label, person or board is given as). */
export function nameRef(v: unknown): {ok: true; value: NameRef} | {ok: false} {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647 ? {ok: true, value: v} : {ok: false};
  const t = textField(v, 1, 200);
  return t.ok ? {ok: true, value: t.value} : {ok: false};
}

/** Up to `max` ids or names; `undefined` stays undefined (nothing to change). */
export function nameRefs(v: unknown, max: number): {ok: true; value: NameRef[] | undefined} | {ok: false} {
  if (v === undefined) return {ok: true, value: undefined};
  if (!Array.isArray(v) || v.length > max) return {ok: false};
  const out: NameRef[] = [];
  for (const item of v) {
    const r = nameRef(item);
    if (!r.ok) return {ok: false};
    if (!out.includes(r.value)) out.push(r.value);
  }
  return {ok: true, value: out};
}

/** A website service's answer: its body when it succeeded, else the answer itself to pass on. */
export type Served<T> = {ok: true; status: number; body: T} | {ok: false; res: Response};
export async function served<T>(pending: Promise<Response> | Response): Promise<Served<T>> {
  const res = await pending;
  if (res.status >= 300) return {ok: false, res};
  return {ok: true, status: res.status, body: (await res.json()) as T};
}

/**
 * A later step of a multi-step write was refused after earlier steps were saved: the refusal as it is, plus
 * `partial: {cardId}` so the client knows the card exists and what to retry.
 */
export async function partial(c: Context, res: Response, cardId: number): Promise<Response> {
  // The service's own refusal (not the client's input), passed on with where the client stands.
  const refused = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const retryAfter = res.headers.get('retry-after');
  if (retryAfter) c.header('Retry-After', retryAfter);
  return c.json({...refused, partial: {cardId}}, res.status as 400);
}

/** Refusal objects of the services (`{status, body}`), answered as they are. */
export const refusal = (c: Context, r: {status: number; body: unknown}) => c.json(r.body as object, r.status as 404);
