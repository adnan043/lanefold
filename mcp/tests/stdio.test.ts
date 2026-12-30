import {execFileSync} from 'node:child_process';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import {newDeviceId, readCredentials, writeCredentials} from '../src/credentials.js';

/**
 * End to end: the built `lanefold-mcp` started over stdio, as an AI tool starts it, against a small fake Lanefold site on
 * this computer. create_card, then get_card, then attach_file; the token goes only to the site, never to the storage.
 */
const ROOT = resolve(import.meta.dirname, '..');
const body = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

describe('lanefold-mcp over stdio', () => {
  let site: Server;
  let origin: string;
  let config: string;
  let client: Client;
  const seen: {method: string; url: string; auth?: string; device?: string; json?: unknown}[] = [];
  const cards = new Map<number, Record<string, unknown>>();
  let stored: Buffer | null = null;

  beforeAll(async () => {
    execFileSync('npx', ['tsc', '-p', 'tsconfig.json'], {cwd: ROOT, stdio: 'inherit'});
    site = createServer(async (req, res) => {
      const raw = await body(req);
      const json = raw.length && req.headers['content-type'] === 'application/json' ? JSON.parse(raw.toString()) : undefined;
      seen.push({method: req.method!, url: req.url!, auth: req.headers.authorization, device: req.headers['x-device-id'] as string, json});
      const send = (status: number, data: unknown) => {
        res.writeHead(status, {'content-type': 'application/json'});
        res.end(JSON.stringify(data));
      };
      if (req.url === '/site-api/auth/token/refresh') return send(200, {ok: true, accessToken: 'access-1', refreshToken: 'b'.repeat(43), tokenType: 'Bearer', expiresIn: 600});
      if (req.url === '/store/f1' && req.method === 'PUT') {
        stored = raw;
        res.writeHead(200).end();
        return;
      }
      if (req.headers.authorization !== 'Bearer access-1') return send(401, {error: 'token_expired', message: 'Expired.'});
      if (req.url === '/site-api/mobile/v1/boards/7/cards' && req.method === 'POST') {
        if (json.list !== 'To do') return send(422, {error: 'invalid_input', message: `No list called "${json.list}" here. Pick one of the choices.`, fields: {list: 'x'}, choices: [{id: 3, name: 'To do'}, {id: 4, name: 'Done'}]});
        const card = {id: 42, number: 42, title: json.title, description: json.description ?? '', list: {id: 3, name: 'To do'}, board: {id: 7, name: 'Launch'}, labels: [], members: [], done: false};
        cards.set(42, card);
        return send(201, {card});
      }
      const one = /^\/site-api\/mobile\/v1\/cards\/(\d+)$/.exec(req.url!);
      if (one && req.method === 'GET') return cards.has(Number(one[1])) ? send(200, {card: cards.get(Number(one[1]))}) : send(404, {error: 'not_found', message: 'Card not found.'});
      if (req.url === '/site-api/mobile/v1/cards/42/attachments') return send(201, {attachmentId: 9, upload: {method: 'PUT', url: `${origin}/store/f1`, headers: {'content-type': 'text/plain'}, expiresAt: null}});
      if (req.url === '/site-api/mobile/v1/attachments/9/complete') return send(200, {attachment: {id: 9, name: 'notes.txt', contentType: 'text/plain', size: stored?.length ?? 0}});
      return send(404, {error: 'not_found', message: 'Not found.'});
    });
    await new Promise<void>(done => site.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    config = await mkdtemp(join(tmpdir(), 'lanefold-mcp-e2e-'));
    await writeCredentials(join(config, 'credentials.json'), {site: origin, deviceId: newDeviceId(), refreshToken: 'a'.repeat(43), name: 'Ada'});

    const transport = new StdioClientTransport({command: process.execPath, args: [join(ROOT, 'dist', 'cli.js')], env: {PATH: process.env.PATH ?? '', LANEFOLD_MCP_CONFIG_DIR: config}, stderr: 'pipe'});
    client = new Client({name: 'e2e', version: '1.0.0'});
    await client.connect(transport);
  }, 60_000);

  afterAll(async () => {
    await client?.close();
    await new Promise(done => site?.close(done));
  });

  it('lists the 16 tools, reads marked read-only and archive marked destructive', async () => {
    const {tools} = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual(
      ['add_checklist', 'add_comment', 'add_sub_card', 'archive_card', 'attach_file', 'create_card', 'get_board', 'get_card', 'link_cards', 'list_boards', 'list_workspaces', 'move_card', 'search_cards', 'set_card_done', 'set_checklist_item', 'update_card'].sort()
    );
    const by = Object.fromEntries(tools.map(t => [t.name, t]));
    for (const read of ['list_workspaces', 'list_boards', 'get_board', 'search_cards', 'get_card']) expect(by[read]!.annotations?.readOnlyHint).toBe(true);
    expect(by.archive_card!.annotations?.destructiveHint).toBe(true);
    expect(by.create_card!.annotations?.readOnlyHint).toBe(false);
  });

  it('create_card, then get_card: the card made by name, read back, the refresh token rotated on disk', async () => {
    const made = await client.callTool({name: 'create_card', arguments: {boardId: 7, list: 'To do', title: 'Write the launch post', description: 'Draft first'}});
    expect(made.isError).toBeFalsy();
    const text = (made.content as {type: string; text: string}[])[0]!.text;
    expect(JSON.parse(text).card).toMatchObject({id: 42, title: 'Write the launch post', list: {name: 'To do'}});

    const read = await client.callTool({name: 'get_card', arguments: {cardId: 42}});
    expect(JSON.parse((read.content as {text: string}[])[0]!.text).card).toMatchObject({id: 42, description: 'Draft first', board: {name: 'Launch'}});

    expect(seen.find(s => s.url.endsWith('/boards/7/cards'))?.json).toEqual({list: 'To do', title: 'Write the launch post', description: 'Draft first'});
    expect((await readCredentials(join(config, 'credentials.json')))?.refreshToken).toBe('b'.repeat(43));
  });

  it('a name that matches nothing comes back as an error with the choices', async () => {
    const out = await client.callTool({name: 'create_card', arguments: {boardId: 7, list: 'Doing', title: 'x'}});
    expect(out.isError).toBe(true);
    const text = (out.content as {text: string}[])[0]!.text;
    expect(text).toContain('No list called "Doing"');
    expect(text).toContain('Choices: To do (id 3), Done (id 4)');
  });

  it('input is checked before any call: a bad id never reaches the site', async () => {
    const before = seen.length;
    const out = await client.callTool({name: 'get_card', arguments: {cardId: -1}});
    expect(out.isError).toBe(true);
    expect(seen.length).toBe(before);
  });

  it('attach_file: grant, bytes to the storage without the token, complete; hidden files refused', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lanefold-mcp-file-'));
    await writeFile(join(dir, 'notes.txt'), 'hello board');
    const out = await client.callTool({name: 'attach_file', arguments: {cardId: 42, path: join(dir, 'notes.txt')}});
    expect(out.isError).toBeFalsy();
    expect(stored?.toString()).toBe('hello board');
    const put = seen.find(s => s.url === '/store/f1')!;
    expect(put.auth).toBeUndefined();
    expect(put.device).toBeUndefined();
    expect(seen.find(s => s.url.endsWith('/attachments'))?.json).toEqual({name: 'notes.txt', contentType: 'text/plain', size: 11});

    await writeFile(join(dir, '.env'), 'SECRET=1');
    const hidden = await client.callTool({name: 'attach_file', arguments: {cardId: 42, path: join(dir, '.env')}});
    expect(hidden.isError).toBe(true);
    expect((hidden.content as {text: string}[])[0]!.text).toContain('Hidden files');
  });

  it('every call carrying the token went to the configured site', () => {
    for (const s of seen) if (s.auth) expect(s.url.startsWith('/site-api/mobile/v1/')).toBe(true);
  });
});
