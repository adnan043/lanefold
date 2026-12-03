import type {Context} from 'hono';
import {createMiddleware} from 'hono/factory';

import {problem} from '../platform/guards';

/** Shared input rules for the Lanefold routes (the client mirrors them; docs/agent/security.md A05). */

/** The launch languages (docs/product/SPEC.md §11). */
export const LOCALES = ['en', 'bn', 'hi', 'ur', 'ar', 'fa', 'es', 'fr', 'pt', 'de', 'it', 'ru', 'tr', 'id', 'zh', 'ja', 'ko', 'vi', 'th', 'sw'] as const;

/** Strict `#rrggbb` (any case); stored upper-case. */
export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export type FieldError = {code: string; message: string};

/**
 * `422 {error, message, fields, fieldCodes}`: `fields` carries English words, `fieldCodes` stable codes
 * (`required`, `too_long`, `invalid`, `out_of_range`, ...) the client localizes.
 */
export function invalid(c: Context, errors: Record<string, FieldError>) {
  const names = Object.keys(errors);
  if (names.length === 0) errors = {input: {code: 'invalid', message: 'Check the form and try again.'}}, names.push('input');
  const fields: Record<string, string> = {};
  const fieldCodes: Record<string, string> = {};
  for (const name of names) {
    fields[name] = errors[name]!.message;
    fieldCodes[name] = errors[name]!.code;
  }
  return c.json({...problem('invalid_input', errors[names[0]!]!.message), fields, fieldCodes}, 422);
}

/** The JSON body as a plain object, or null (an array, a string, nothing). */
export function objectOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** `application/json` or a `+json` type, with any parameters (the media types Hono's json validator reads). */
const JSON_TYPE = /^application\/([\w.-]+\+)?json$/i;

/**
 * Every Site API body is JSON (API-3). Hono's json validator hands `{}` to a route for a body of any other type
 * (text/plain, a form, none), and a route with defaults would then act on it (rotate an invite link, move a lane to the
 * start). A write that carries a body that is not JSON is refused with 415 here, before any validator runs. A write
 * with an empty body (`POST /…/archive`) passes, as before.
 */
export const jsonBodies = createMiddleware(async (c, next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();
  const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim();
  if (JSON_TYPE.test(type)) return next();
  if (c.req.raw.body === null) return next();
  // No length (HTTP/2, a stream): read it to know. Mounted after `bodyLimit`, so this read is bounded; Hono keeps it.
  const length = c.req.header('content-length');
  const hasBody = length !== undefined ? length !== '0' : (await c.req.text()).length > 0;
  if (!hasBody) return next();
  return c.json(problem('unsupported_media_type', 'Send the request body as JSON (Content-Type: application/json).'), 415);
});

/** A positive safe integer from a path or query value, else undefined. */
export function idOf(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : undefined;
}

/**
 * A NUL character or a lone UTF-16 surrogate (half of an emoji): Postgres refuses both (`text` refuses NUL, `jsonb`
 * refuses either), so they would surface as a 500. Refused as a field error instead (API-2).
 */
// eslint-disable-next-line no-control-regex
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** True when the text holds a character the database cannot store (see UNSTORABLE). */
export const hasUnstorableChars = (text: string): boolean => UNSTORABLE.test(text);

// eslint-disable-next-line no-control-regex
const UNSTORABLE_ALL = new RegExp(UNSTORABLE.source, 'g');

/**
 * A search box's `?q=`: trimmed, at most `max` characters, with what the database cannot read taken out (a NUL made
 * the people pickers answer 500, API-5). Nothing that matches is not an error: the search finds less.
 */
export function queryText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max).replace(UNSTORABLE_ALL, '').trim() : '';
}

export const UNSTORABLE_MESSAGE = 'Remove the invisible or broken characters and try again.';
const UNSTORABLE_ERROR: FieldError = {code: 'invalid', message: UNSTORABLE_MESSAGE};

/** A trimmed string within [min, max] characters, or an error. */
export function textField(value: unknown, min: number, max: number): {ok: true; value: string} | {ok: false; error: FieldError} {
  if (typeof value !== 'string') return {ok: false, error: {code: 'required', message: `Enter ${min === 0 ? 'text' : 'a value'}.`}};
  if (hasUnstorableChars(value)) return {ok: false, error: UNSTORABLE_ERROR};
  const text = value.trim();
  if (text.length < min) return {ok: false, error: {code: 'required', message: `Use at least ${min} character${min === 1 ? '' : 's'}.`}};
  if (text.length > max) return {ok: false, error: {code: 'too_long', message: `Use at most ${max} characters.`}};
  return {ok: true, value: text};
}

/** An integer in [min, max] (a number or a numeric string is NOT coerced: JSON numbers only). */
export function intField(value: unknown, min: number, max: number): {ok: true; value: number} | {ok: false; error: FieldError} {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return {ok: false, error: {code: 'out_of_range', message: `Use a whole number from ${min} to ${max}.`}};
  }
  return {ok: true, value};
}

/** Escapes `%`, `_` and `\` so user text is a literal in ILIKE. */
export const likeEscape = (text: string) => text.replace(/[\\%_]/g, ch => `\\${ch}`);

/**
 * Whether the file storage confirmed a DIFFERENT file than the upload row announced (SEC-3): the real size or type
 * (`completeUpload()`'s answer) is not what was declared, checked and granted. The caller then refuses the completion
 * (409), so the declared size that counters and plan checks used stays the true one. A storage answer that leaves a
 * field out (an older API) is not a mismatch for that field. Types compare without parameters, in lower case.
 */
export function storedDiffers(stored: {size?: unknown; contentType?: unknown}, row: {size: number; contentType: string}): boolean {
  if (typeof stored.size === 'number' && stored.size !== row.size) return true;
  const base = (type: string) => type.split(';')[0]!.trim().toLowerCase();
  return typeof stored.contentType === 'string' && stored.contentType !== '' && base(stored.contentType) !== base(row.contentType);
}
