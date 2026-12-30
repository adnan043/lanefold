import {mkdtemp, readFile, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {describe, expect, it} from 'vitest';

import {configDir, deleteCredentials, newDeviceId, readCredentials, siteOrigin, writeCredentials} from '../src/credentials.js';

const tmp = () => mkdtemp(join(tmpdir(), 'lanefold-mcp-creds-'));
const sample = {site: 'https://acme.example', deviceId: newDeviceId(), refreshToken: 'r'.repeat(43), name: 'Ada'};

describe('the token store', () => {
  it('keeps the sign-in owner-only: the file 0600, its folder 0700', async () => {
    const path = join(await tmp(), 'nested', 'credentials.json');
    await writeCredentials(path, sample);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(path, '..'))).mode & 0o777).toBe(0o700);
    expect(await readCredentials(path)).toEqual(sample);
  });

  it('stores no access token and no email, only the site, the install id, the refresh token and a name', async () => {
    const path = join(await tmp(), 'credentials.json');
    await writeCredentials(path, sample);
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8'))).sort()).toEqual(['deviceId', 'name', 'refreshToken', 'site']);
  });

  it('reads nothing from a missing, broken or foreign file, or one pointing at a non-https site', async () => {
    const dir = await tmp();
    expect(await readCredentials(join(dir, 'none.json'))).toBeNull();
    await writeFile(join(dir, 'bad.json'), '{not json');
    expect(await readCredentials(join(dir, 'bad.json'))).toBeNull();
    await writeFile(join(dir, 'http.json'), JSON.stringify({...sample, site: 'http://evil.example'}));
    expect(await readCredentials(join(dir, 'http.json'))).toBeNull();
    await writeFile(join(dir, 'path.json'), JSON.stringify({...sample, site: 'https://acme.example/x'}));
    expect(await readCredentials(join(dir, 'path.json'))).toBeNull();
    await writeFile(join(dir, 'device.json'), JSON.stringify({...sample, deviceId: 'short'}));
    expect(await readCredentials(join(dir, 'device.json'))).toBeNull();
  });

  it('logout deletes the file', async () => {
    const path = join(await tmp(), 'credentials.json');
    await writeCredentials(path, sample);
    await deleteCredentials(path);
    expect(await readCredentials(path)).toBeNull();
  });

  it('a new install id is random and fits the platform (16 to 128 of A-Z a-z 0-9 - _)', () => {
    const a = newDeviceId();
    expect(a).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(newDeviceId()).not.toBe(a);
  });

  it('the site address: https only (http only for this computer), no path, no user name', () => {
    expect(siteOrigin('https://acme.example/dashboard/')).toBe('https://acme.example');
    expect(siteOrigin('http://localhost:4321')).toBe('http://localhost:4321');
    expect(() => siteOrigin('http://acme.example')).toThrow(/https/);
    expect(() => siteOrigin('https://me:pw@acme.example')).toThrow(/user name/);
    expect(() => siteOrigin('acme')).toThrow(/web address/);
  });

  it('the folder follows LANEFOLD_MCP_CONFIG_DIR, then XDG_CONFIG_HOME', () => {
    expect(configDir({LANEFOLD_MCP_CONFIG_DIR: '/x/y'})).toBe('/x/y');
    expect(configDir({XDG_CONFIG_HOME: '/cfg'})).toBe(join('/cfg', 'lanefold-mcp'));
  });
});
