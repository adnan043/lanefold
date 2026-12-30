import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {beforeEach, describe, expect, it} from 'vitest';

import {newDeviceId, readCredentials, writeCredentials} from '../src/credentials.js';
import {login, logout} from '../src/login.js';

const SITE = 'https://acme.example';
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), {status});
type Call = {path: string; body: Record<string, unknown>; headers: Headers};

let path: string;
let calls: Call[];
const fake = (answers: Record<string, (body: Record<string, unknown>) => Response>) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    expect(url.startsWith(`${SITE}/site-api/auth/`)).toBe(true);
    const call = {path: url.slice(`${SITE}/site-api/auth`.length), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers)};
    calls.push(call);
    return answers[call.path]!(call.body);
  }) as typeof fetch;

const asker = (answers: string[]) => {
  const asked: string[] = [];
  return {asked, ask: async (q: string) => (asked.push(q), answers.shift() ?? '')};
};

beforeEach(async () => {
  path = join(await mkdtemp(join(tmpdir(), 'lanefold-mcp-login-')), 'credentials.json');
  calls = [];
});

describe('lanefold-mcp login / logout', () => {
  it('the emailed code: asks the email and the code, keeps only the refresh token (no password, no email)', async () => {
    const {ask, asked} = asker(['ada@acme.example', '123 456']);
    const name = await login({
      site: SITE,
      credentialsPath: path,
      ask,
      say: () => undefined,
      fetch: fake({
        '/token/code': () => reply(200, {ok: true}),
        '/token/code/verify': b => (expect(b).toEqual({email: 'ada@acme.example', code: '123456'}), reply(200, {ok: true, user: {id: 1, name: 'Ada', email: 'ada@acme.example'}, accessToken: 'x', refreshToken: 'r'.repeat(43)})),
      }),
    });
    expect(name).toBe('Ada');
    expect(asked).toHaveLength(2);
    const saved = await readCredentials(path);
    expect(saved).toMatchObject({site: SITE, refreshToken: 'r'.repeat(43), name: 'Ada'});
    expect(JSON.stringify(saved)).not.toContain('ada@acme.example');
    // One install id on every call.
    expect(new Set(calls.map(c => c.headers.get('x-device-id')))).toEqual(new Set([saved!.deviceId]));
  });

  it('two-step sign-in: the authenticator code after the emailed one; a wrong code may be typed again', async () => {
    const {ask} = asker(['000000', '654321', '111111']);
    let verify = 0;
    await login({
      site: SITE,
      credentialsPath: path,
      email: 'ada@acme.example',
      ask,
      say: () => undefined,
      fetch: fake({
        '/token/code': () => reply(200, {ok: true}),
        '/token/code/verify': () => (++verify === 1 ? reply(400, {error: 'invalid_code', message: 'That code is wrong.'}) : reply(202, {twoFactor: true, challenge: 'ch'})),
        '/token/two-factor': b => (expect(b).toEqual({challenge: 'ch', code: '111111'}), reply(200, {user: {name: 'Ada'}, accessToken: 'x', refreshToken: 's'.repeat(43)})),
      }),
    });
    expect((await readCredentials(path))?.refreshToken).toBe('s'.repeat(43));
  });

  it('keeps the install id when signing in again to the same site, and ends the older sign-in', async () => {
    const deviceId = newDeviceId();
    await writeCredentials(path, {site: SITE, deviceId, refreshToken: 'o'.repeat(43)});
    const {ask} = asker(['123456']);
    await login({
      site: SITE,
      credentialsPath: path,
      email: 'ada@acme.example',
      ask,
      say: () => undefined,
      fetch: fake({
        '/token/code': () => reply(200, {}),
        '/token/code/verify': () => reply(200, {user: {name: 'Ada'}, refreshToken: 'n'.repeat(43)}),
        '/token/revoke': b => (expect(b).toEqual({refreshToken: 'o'.repeat(43)}), reply(200, {ok: true})),
      }),
    });
    expect((await readCredentials(path))?.deviceId).toBe(deviceId);
    expect(calls.map(c => c.path)).toContain('/token/revoke');
  });

  it('logout revokes on the site, then deletes the file; a site that is down still loses the file', async () => {
    await writeCredentials(path, {site: SITE, deviceId: newDeviceId(), refreshToken: 'o'.repeat(43)});
    expect(await logout(path, fake({'/token/revoke': () => reply(200, {ok: true})}))).toBe('signed_out');
    expect(await readCredentials(path)).toBeNull();
    await writeCredentials(path, {site: SITE, deviceId: newDeviceId(), refreshToken: 'o'.repeat(43)});
    expect(await logout(path, (() => Promise.reject(new Error('offline'))) as typeof fetch)).toBe('local_only');
    expect(await readCredentials(path)).toBeNull();
    expect(await logout(path)).toBe('not_signed_in');
  });
});
