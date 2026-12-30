import {type Credentials, readCredentials, writeCredentials} from './credentials.js';

/**
 * Talks to one Lanefold site as the signed-in person: the platform's bearer-token sign-in (`/site-api/auth/token/*`) and
 * the site's token clients' API (`/site-api/mobile/v1/*`, docs/api-contract-mobile-v1.md).
 *
 * - The access token lives in memory only (10 minutes). On `401 token_expired` (or the first call) it refreshes ONCE
 *   with the stored refresh token, saves the new refresh token (it rotates on every use), and retries the call once.
 * - `409 refresh_race`: another refresh won (a parallel call, or another copy of this server using the same file). The
 *   newest refresh token is read back from the file and the refresh tried again, once.
 * - `401 signed_out`: the sign-in is over (signed out everywhere, a password change, a reused token): `SignedOut`.
 * - Tokens are only ever sent to the configured site, never logged, and API calls never follow a redirect.
 */
export const APP_VERSION = '0.1.0';

export class SignedOut extends Error {
  constructor(site?: string) {
    super(`Not signed in to Lanefold. In a terminal, run: lanefold-mcp login --site ${site ?? 'https://<your site>'}`);
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown>
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export type ClientOptions = {credentialsPath: string; fetch?: Fetch; retryDelayMs?: number};

/** A call that hangs never holds the AI tool: 30 seconds for an API call, 10 minutes for a file's bytes. */
export const CALL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const json = async (res: Response): Promise<Record<string, unknown>> => {
  const text = await res.text();
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {value: v};
  } catch {
    return {message: text.slice(0, 200)};
  }
};

/** The headers every call from this install carries (never a token). */
export const appHeaders = (deviceId: string): Record<string, string> => ({
  'x-device-id': deviceId,
  'x-app-version': APP_VERSION,
  'x-app-platform': 'mcp',
  'user-agent': `lanefold-mcp/${APP_VERSION}`,
  accept: 'application/json',
});

export class LanefoldClient {
  private accessToken: string | null = null;
  private refreshing: Promise<void> | null = null;
  private creds: Credentials | null = null;
  private readonly fetch: Fetch;

  constructor(private readonly options: ClientOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  /** The stored sign-in (read once, and again after a refresh race). */
  async credentials(): Promise<Credentials> {
    this.creds ??= await readCredentials(this.options.credentialsPath);
    if (!this.creds) throw new SignedOut();
    return this.creds;
  }

  /** A call to `/site-api/mobile/v1<path>` as the signed-in person; the answer's JSON, or an `ApiError`. */
  async call<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.accessToken) await this.refresh();
    let res = await this.send(method, path, body);
    if (res.status === 401) {
      // token_expired (or a token the server no longer takes): refresh once, retry once.
      await res.body?.cancel();
      this.accessToken = null;
      await this.refresh();
      res = await this.send(method, path, body);
      if (res.status === 401) {
        await res.body?.cancel();
        this.accessToken = null;
        throw new SignedOut((await this.credentials()).site);
      }
    }
    const out = await json(res);
    if (!res.ok) {
      const code = typeof out.error === 'string' ? out.error : `http_${res.status}`;
      const message = typeof out.message === 'string' ? out.message : `The site answered ${res.status}.`;
      throw new ApiError(res.status, code, message, out);
    }
    return out as T;
  }

  /**
   * Step 2 of an attachment: PUT the bytes to the signed address the site gave, with exactly its headers. No token and
   * none of this install's headers go there: the address itself is the permission.
   */
  async upload(grant: {url: string; headers?: Record<string, string>}, bytes: Uint8Array): Promise<void> {
    const {site} = await this.credentials();
    const url = new URL(grant.url, site);
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('The site gave an upload address that is not https; nothing was sent.');
    const res = await this.fetch(url, {method: 'PUT', headers: grant.headers ?? {}, body: bytes, redirect: 'error', signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS)});
    await res.body?.cancel();
    if (!res.ok) throw new Error(`The file storage refused the upload (${res.status}). Try again in a moment.`);
  }

  private async send(method: string, path: string, body?: unknown): Promise<Response> {
    const creds = await this.credentials();
    const headers: Record<string, string> = {...appHeaders(creds.deviceId), authorization: `Bearer ${this.accessToken}`};
    if (body !== undefined) headers['content-type'] = 'application/json';
    return this.fetch(`${creds.site}/site-api/mobile/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  }

  /** New tokens from the stored refresh token (one at a time: parallel calls wait for the same refresh). */
  refresh(): Promise<void> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(raced = false): Promise<void> {
    const creds = await this.credentials();
    const res = await this.fetch(`${creds.site}/site-api/auth/token/refresh`, {
      method: 'POST',
      headers: {...appHeaders(creds.deviceId), 'content-type': 'application/json'},
      body: JSON.stringify({refreshToken: creds.refreshToken}),
      redirect: 'error',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
    const out = await json(res);
    if (res.ok && typeof out.accessToken === 'string' && typeof out.refreshToken === 'string') {
      this.accessToken = out.accessToken;
      const user = out.user as {name?: unknown} | undefined;
      this.creds = {...creds, refreshToken: out.refreshToken, name: typeof user?.name === 'string' ? user.name : (creds.name ?? null)};
      await writeCredentials(this.options.credentialsPath, this.creds);
      return;
    }
    if (res.status === 409 && !raced) {
      // Another refresh used this token first: take the newest one it saved, and try again once.
      await new Promise(resolve => setTimeout(resolve, this.options.retryDelayMs ?? 300));
      this.creds = await readCredentials(this.options.credentialsPath);
      return this.doRefresh(true);
    }
    this.accessToken = null;
    // Only a 401 ends the sign-in; anything else (rate limited, the site down) keeps the stored token for next time.
    if (res.status === 401 || res.status === 409) throw new SignedOut(creds.site);
    const code = typeof out.error === 'string' ? out.error : `http_${res.status}`;
    throw new ApiError(res.status, code, typeof out.message === 'string' ? out.message : `The site answered ${res.status} to the sign-in refresh.`, out);
  }
}
