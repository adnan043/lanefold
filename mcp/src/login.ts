import {appHeaders, CALL_TIMEOUT_MS} from './client.js';
import {type Credentials, deleteCredentials, newDeviceId, readCredentials, writeCredentials} from './credentials.js';

/**
 * `lanefold-mcp login` / `logout`: the platform's emailed-code sign-in for apps (`/site-api/auth/token/code`, then
 * `/code/verify`, then `/two-factor` when the account has two-step sign-in on). No password is asked for or stored: what
 * is kept is the rotating refresh token, bound to this install's random id.
 */
type Fetch = typeof fetch;
export type Ask = (question: string) => Promise<string>;

type Answer = {status: number; body: Record<string, unknown>};

async function post(fetchFn: Fetch, site: string, deviceId: string, path: string, body: unknown): Promise<Answer> {
  const res = await fetchFn(`${site}/site-api/auth${path}`, {
    method: 'POST',
    headers: {...appHeaders(deviceId), 'content-type': 'application/json'},
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const text = await res.text();
  let parsed: unknown = {};
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = {};
  }
  return {status: res.status, body: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}};
}

const said = (a: Answer, fallback: string) => (typeof a.body.message === 'string' ? a.body.message : fallback);

export type LoginOptions = {site: string; credentialsPath: string; ask: Ask; say: (line: string) => void; email?: string; fetch?: Fetch};

/** Signs in and saves the sign-in; returns the person's name (never their email). Throws an Error with plain words. */
export async function login(o: LoginOptions): Promise<string> {
  const fetchFn = o.fetch ?? globalThis.fetch;
  // Keep this install's id across sign-ins to the same site (one device in the person's "Signed-in devices").
  const before = await readCredentials(o.credentialsPath);
  const deviceId = before?.site === o.site ? before.deviceId : newDeviceId();

  const email = (o.email ?? (await o.ask('Your email for this Lanefold site: '))).trim();
  if (!email || email.length > 254 || !email.includes('@')) throw new Error('That is not an email address.');
  const sent = await post(fetchFn, o.site, deviceId, '/token/code', {email});
  if (sent.status !== 200) throw new Error(said(sent, `The site could not send a sign-in code (${sent.status}).`));
  o.say('If that email has an account here, a 6-digit sign-in code is on its way.');

  let answer: Answer | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = (await o.ask('The 6-digit code from the email: ')).replace(/\s+/g, '');
    answer = await post(fetchFn, o.site, deviceId, '/token/code/verify', {email, code});
    if (answer.status === 200 || answer.status === 202) break;
    if (answer.status === 429 || attempt === 2) throw new Error(said(answer, 'That code did not work.'));
    o.say(said(answer, 'That code did not work.'));
  }
  if (answer?.status === 202 && answer.body.twoFactor === true && typeof answer.body.challenge === 'string') {
    const challenge = answer.body.challenge;
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = (await o.ask('Two-step sign-in: the code from your authenticator app (or a recovery code): ')).trim();
      answer = await post(fetchFn, o.site, deviceId, '/token/two-factor', {challenge, code});
      if (answer.status === 200) break;
      if (answer.status === 429 || attempt === 2) throw new Error(said(answer, 'That code did not work.'));
      o.say(said(answer, 'That code did not work.'));
    }
  }
  const body = answer?.body ?? {};
  if (answer?.status !== 200 || typeof body.refreshToken !== 'string') throw new Error(said(answer ?? {status: 0, body: {}}, 'Sign-in did not finish.'));
  const user = body.user as {name?: unknown} | undefined;
  const name = typeof user?.name === 'string' ? user.name : null;
  const creds: Credentials = {site: o.site, deviceId, refreshToken: body.refreshToken, name};
  await writeCredentials(o.credentialsPath, creds);
  // An earlier sign-in on another site (or this one) is ended on the site, best effort.
  if (before && before.refreshToken !== creds.refreshToken) await revoke(fetchFn, before).catch(() => undefined);
  return name ?? 'you';
}

async function revoke(fetchFn: Fetch, creds: Credentials): Promise<boolean> {
  const a = await post(fetchFn, creds.site, creds.deviceId, '/token/revoke', {refreshToken: creds.refreshToken});
  return a.status === 200;
}

/** Ends the sign-in on the site (best effort: an offline site still loses the file) and deletes the stored file. */
export async function logout(credentialsPath: string, fetchFn: Fetch = globalThis.fetch): Promise<'signed_out' | 'local_only' | 'not_signed_in'> {
  const creds = await readCredentials(credentialsPath);
  if (!creds) {
    await deleteCredentials(credentialsPath);
    return 'not_signed_in';
  }
  const ended = await revoke(fetchFn, creds).catch(() => false);
  await deleteCredentials(credentialsPath);
  return ended ? 'signed_out' : 'local_only';
}
