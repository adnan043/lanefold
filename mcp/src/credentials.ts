import {randomBytes} from 'node:crypto';
import {chmod, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

/**
 * The sign-in this install keeps: which site, this install's random device id, and the rotating refresh token. Never a
 * password, never an access token (those live in memory for 10 minutes). One JSON file, readable by this user only
 * (0600, in a 0700 folder): `~/.config/lanefold-mcp/credentials.json` (`$XDG_CONFIG_HOME` and
 * `LANEFOLD_MCP_CONFIG_DIR` move it).
 */
export type Credentials = {
  site: string;
  deviceId: string;
  refreshToken: string;
  /** The signed-in person's name, for `whoami` (never their email). */
  name?: string | null;
};

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LANEFOLD_MCP_CONFIG_DIR) return env.LANEFOLD_MCP_CONFIG_DIR;
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'lanefold-mcp');
}

export const credentialsPath = (env: NodeJS.ProcessEnv = process.env) => join(configDir(env), 'credentials.json');

/** A new install id: 16 random bytes (the platform takes 16 to 128 letters, digits, `-` and `_`). */
export const newDeviceId = () => `mcp-${randomBytes(16).toString('hex')}`;

const DEVICE_ID = /^[A-Za-z0-9_-]{16,128}$/;

/** The stored sign-in, or null when there is none (or the file is not one of ours). */
export async function readCredentials(path: string): Promise<Credentials | null> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const v = JSON.parse(text) as Partial<Credentials>;
    if (typeof v.site !== 'string' || typeof v.deviceId !== 'string' || !DEVICE_ID.test(v.deviceId) || typeof v.refreshToken !== 'string' || !v.refreshToken) return null;
    // The address is checked again on every read: a token is only ever sent to an https site (siteOrigin).
    if (siteOrigin(v.site) !== v.site) return null;
    return {site: v.site, deviceId: v.deviceId, refreshToken: v.refreshToken, name: typeof v.name === 'string' ? v.name : null};
  } catch {
    return null;
  }
}

/** Saves the sign-in atomically (a temporary file, then rename), owner-only (0600) in an owner-only folder (0700). */
export async function writeCredentials(path: string, creds: Credentials): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, {recursive: true, mode: 0o700});
  await chmod(dir, 0o700).catch(() => undefined);
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tmp, `${JSON.stringify(creds, null, 2)}\n`, {mode: 0o600});
  await chmod(tmp, 0o600);
  await rename(tmp, path);
}

export async function deleteCredentials(path: string): Promise<void> {
  await rm(path, {force: true});
}

/**
 * The site's address, checked: https (http only for this computer, while developing), no path, no credentials in it.
 * Tokens are only ever sent there.
 */
export function siteOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`Not a web address: ${raw}`);
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Use the site\'s https:// address.');
  if (url.username || url.password) throw new Error('Leave the user name and password out of the address.');
  return url.origin;
}
