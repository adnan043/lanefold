import {describe, expect, it} from 'vitest';

import {app} from '../src/server/app';
import {queryText} from '../src/server/validation';

/** Fix group "API hygiene" (no database): 405 + Allow (API-7), non-JSON bodies are 415 (API-3), search text (API-5). */

const ORIGIN = 'https://site.example';
const TOKEN = 'unit-csrf-token';

async function send(method: string, path: string, init: {body?: string; type?: string} = {}) {
  const headers = new Headers({origin: ORIGIN, 'sec-fetch-site': 'same-origin', cookie: `__Host-site_csrf=${TOKEN}`, 'x-csrf-token': TOKEN});
  if (init.type !== undefined) headers.set('content-type', init.type);
  const res = await app.request(`${ORIGIN}${path}`, {method, headers, body: init.body});
  return {status: res.status, allow: res.headers.get('allow'), json: (await res.json()) as {error?: string}};
}

describe('a method the path does not define is a 405 with Allow (API-7)', () => {
  it('PUT /account/export → 405, Allow: GET, HEAD', async () => {
    const res = await send('PUT', '/site-api/account/export');
    expect(res.status).toBe(405);
    expect(res.json.error).toBe('method_not_allowed');
    expect(res.allow).toBe('GET, HEAD');
  });

  it('a path with a parameter lists every method it answers', async () => {
    const res = await send('PUT', '/site-api/saved-filters/12');
    expect(res.status).toBe(405);
    expect(res.allow?.split(', ')).toEqual(expect.arrayContaining(['DELETE', 'PATCH']));
  });

  it('an unknown path is still the 404', async () => {
    const res = await send('PUT', '/site-api/no-such-thing');
    expect(res.status).toBe(404);
    expect(res.json.error).toBe('not_found');
    expect(res.allow).toBeNull();
  });
});

describe('a write whose body is not JSON is a 415 before any route runs (API-3)', () => {
  it('text/plain, a form, or no content type with a body', async () => {
    const body = '{"role":"member"}';
    for (const type of ['text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const res = await send('POST', '/site-api/boards/1/invite-link', {body, type});
      expect(res.status, type).toBe(415);
      expect(res.json.error).toBe('unsupported_media_type');
    }
    const req = new Request(`${ORIGIN}/site-api/boards/1/invite-link`, {
      method: 'POST',
      headers: {origin: ORIGIN, cookie: `__Host-site_csrf=${TOKEN}`, 'x-csrf-token': TOKEN, 'content-length': String(body.length)},
      body,
    });
    req.headers.delete('content-type');
    expect((await app.request(req)).status).toBe(415);
  });

  it('JSON (with parameters or a +json type) and a write with no body pass on to the route', async () => {
    for (const type of ['application/json', 'application/json; charset=utf-8', 'application/merge-patch+json']) {
      expect((await send('POST', '/site-api/boards/1/invite-link', {body: '{}', type})).status, type).not.toBe(415);
    }
    expect((await send('POST', '/site-api/boards/1/invite-link')).status).not.toBe(415);
  });
});

describe('queryText: a search box value the database can read (API-5)', () => {
  it('drops NUL and lone surrogates, keeps real emoji, trims and bounds', () => {
    expect(queryText('a\u0000b', 80)).toBe('ab');
    expect(queryText('\u0000', 80)).toBe('');
    expect(queryText(' x\ud800y ', 80)).toBe('xy');
    expect(queryText('🚀 go', 80)).toBe('🚀 go');
    expect(queryText('ab🚀', 3)).toBe('ab');
    expect(queryText(['a'], 80)).toBe('');
  });
});
