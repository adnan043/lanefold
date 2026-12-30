import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {beforeEach, describe, expect, it} from 'vitest';

import {ApiError, LanefoldClient, SignedOut} from '../src/client.js';
import {newDeviceId, readCredentials, writeCredentials} from '../src/credentials.js';

const SITE = 'https://acme.example';
const tok = (c: string) => c.repeat(43);

type Call = {url: string; method: string; headers: Headers; body: unknown};
type Handler = (call: Call) => Response | Promise<Response>;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});

let path: string;
let calls: Call[];
const deviceId = newDeviceId();

function client(handler: Handler) {
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    expect(init?.redirect).toBe('error');
    const call = {url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body};
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return new LanefoldClient({credentialsPath: path, fetch: fetchFn, retryDelayMs: 1});
}

beforeEach(async () => {
  path = join(await mkdtemp(join(tmpdir(), 'lanefold-mcp-client-')), 'credentials.json');
  calls = [];
  await writeCredentials(path, {site: SITE, deviceId, refreshToken: tok('a'), name: 'Ada'});
});

describe('the client: refresh, refresh_race, signed_out', () => {
  it('refreshes before the first call, saves the rotated refresh token, and sends the bearer only to the site', async () => {
    const c = client(call => {
      if (call.url.endsWith('/auth/token/refresh')) {
        expect(call.body).toEqual({refreshToken: tok('a')});
        expect(call.headers.has('authorization')).toBe(false);
        return reply(200, {ok: true, accessToken: 'access-1', refreshToken: tok('b')});
      }
      expect(call.url).toBe(`${SITE}/site-api/mobile/v1/workspaces`);
      expect(call.headers.get('authorization')).toBe('Bearer access-1');
      return reply(200, {workspaces: []});
    });
    expect(await c.call('GET', '/workspaces')).toEqual({workspaces: []});
    expect((await readCredentials(path))?.refreshToken).toBe(tok('b'));
    for (const call of calls) {
      expect(call.url.startsWith(`${SITE}/`)).toBe(true);
      expect(call.headers.get('x-device-id')).toBe(deviceId);
      expect(call.headers.get('x-app-platform')).toBe('mcp');
      expect(call.headers.get('x-app-version')).toBe('0.1.0');
    }
  });

  it('on 401 token_expired refreshes once and retries the call once', async () => {
    let n = 0;
    const c = client(call => {
      if (call.url.endsWith('/refresh')) return reply(200, {accessToken: `access-${++n}`, refreshToken: tok(n === 1 ? 'b' : 'c')});
      return call.headers.get('authorization') === 'Bearer access-1' ? reply(401, {error: 'token_expired', message: 'Expired.'}) : reply(200, {ok: true});
    });
    expect(await c.call('GET', '/cards/1')).toEqual({ok: true});
    expect(calls.map(x => x.url.split('/site-api/')[1])).toEqual(['auth/token/refresh', 'mobile/v1/cards/1', 'auth/token/refresh', 'mobile/v1/cards/1']);
    expect((await readCredentials(path))?.refreshToken).toBe(tok('c'));
  });

  it('parallel calls share one refresh', async () => {
    let refreshes = 0;
    const c = client(call => (call.url.endsWith('/refresh') ? (refreshes++, reply(200, {accessToken: 'x', refreshToken: tok('b')})) : reply(200, {})));
    await Promise.all([c.call('GET', '/a'), c.call('GET', '/b'), c.call('GET', '/c')]);
    expect(refreshes).toBe(1);
  });

  it('409 refresh_race: takes the newest refresh token another copy saved and tries again once', async () => {
    const c = client(async call => {
      if (call.url.endsWith('/refresh')) {
        const {refreshToken} = call.body as {refreshToken: string};
        if (refreshToken === tok('a')) {
          // Another copy of the server (same file) won the race and saved its rotated token.
          await writeCredentials(path, {site: SITE, deviceId, refreshToken: tok('z'), name: 'Ada'});
          return reply(409, {error: 'refresh_race', message: 'Already refreshed.'});
        }
        expect(refreshToken).toBe(tok('z'));
        return reply(200, {accessToken: 'access-z', refreshToken: tok('y')});
      }
      return reply(200, {done: true});
    });
    expect(await c.call('GET', '/workspaces')).toEqual({done: true});
    expect((await readCredentials(path))?.refreshToken).toBe(tok('y'));
  });

  it('401 signed_out ends it: SignedOut, which tells the person to log in again', async () => {
    const c = client(() => reply(401, {error: 'signed_out', message: 'Signed out.'}));
    const error = await c.call('GET', '/workspaces').catch(e => e);
    expect(error).toBeInstanceOf(SignedOut);
    expect((error as Error).message).toContain(`lanefold-mcp login --site ${SITE}`);
  });

  it('a second 409 after the race is signed out too; a 401 after a fresh token is signed out', async () => {
    const raced = client(() => reply(409, {error: 'refresh_race'}));
    expect(await raced.call('GET', '/x').catch(e => e)).toBeInstanceOf(SignedOut);
    calls = [];
    const refused = client(call => (call.url.endsWith('/refresh') ? reply(200, {accessToken: 'a', refreshToken: tok('b')}) : reply(401, {error: 'token_expired'})));
    expect(await refused.call('GET', '/x').catch(e => e)).toBeInstanceOf(SignedOut);
    expect(calls.filter(x => x.url.endsWith('/refresh'))).toHaveLength(2);
  });

  it('a site that is down is not a sign-out: the stored token stays', async () => {
    const c = client(() => reply(503, {error: 'unavailable', message: 'Down.'}));
    const error = await c.call('GET', '/x').catch(e => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((await readCredentials(path))?.refreshToken).toBe(tok('a'));
  });

  it('no stored sign-in: SignedOut without a network call', async () => {
    const empty = new LanefoldClient({credentialsPath: join(path, '..', 'none.json'), fetch: (() => Promise.reject(new Error('no call'))) as typeof fetch});
    expect(await empty.call('GET', '/x').catch(e => e)).toBeInstanceOf(SignedOut);
  });

  it('an API refusal is an ApiError with the site\'s words and body (choices included)', async () => {
    const c = client(call =>
      call.url.endsWith('/refresh')
        ? reply(200, {accessToken: 'a', refreshToken: tok('b')})
        : reply(422, {error: 'invalid_input', message: 'No list called "Doing" here.', fields: {list: 'No list called "Doing" here.'}, choices: [{id: 3, name: 'To do'}]})
    );
    const error = (await c.call('POST', '/boards/1/cards', {list: 'Doing', title: 'x'}).catch(e => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect([error.status, error.code, error.message]).toEqual([422, 'invalid_input', 'No list called "Doing" here.']);
    expect(error.body.choices).toEqual([{id: 3, name: 'To do'}]);
  });

  it('upload: PUTs the bytes with only the grant\'s headers (no token), and refuses a non-https address', async () => {
    const c = client(call => {
      if (call.url.endsWith('/refresh')) return reply(200, {accessToken: 'a', refreshToken: tok('b')});
      expect(call.headers.has('authorization')).toBe(false);
      expect(call.headers.has('x-device-id')).toBe(false);
      expect(call.headers.get('content-type')).toBe('text/plain');
      return new Response(null, {status: 200});
    });
    await c.upload({url: 'https://store.example/f1', headers: {'content-type': 'text/plain'}}, new Uint8Array([104, 105]));
    expect(calls.at(-1)?.url).toBe('https://store.example/f1');
    await expect(c.upload({url: 'http://store.example/f1'}, new Uint8Array([1]))).rejects.toThrow(/https/);
  });
});
