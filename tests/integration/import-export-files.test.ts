import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {fileKey} from '../../src/lib/import-files';
import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {buildWorkspaceExport} from '../../src/server/workspace-export';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

/** An address anywhere in an answer: never. */
const EMAIL = /[^\s"@]+@[^\s"@]+\.[^\s"@]+/;
const card = (ext: string) => ({ext, lane: 'l1', title: `Card ${ext}`, desc: '', due: null, done: false, priority: 'none', labels: [], people: [], parent: null, comments: []});

/** Images in import and export (roadmap item 20): file links for "Download with files", files of an import (real Postgres). */
describe.skipIf(!DATABASE_URL)('import and export files (integration, real Postgres)', () => {
  let ann: Browser; // owner of A (Team)
  let ada: Browser; // admin of A
  let meg: Browser; // member of A
  let vic: Browser; // viewer of A
  let bob: Browser; // owner of B
  let annId: number;
  let adaId: number;
  let megId: number;
  let wsA: number;
  let wsB: number;
  let n = 0;

  // The platform's files API (src/platform/files.ts): uploads, complete, links, usage.
  const harnessFetch = globalThis.fetch;
  let fileSeq = 0;
  let usage: J = {usedBytes: 0, limitBytes: null, onExceed: 'block', maxFileBytes: 5 * 1024 ** 3};
  const stored = new Map<string, {contentType: string; size: number}>();
  beforeAll(() => {
    configureEnv();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = /\/api\/site\/v1\/files(\/.*)?$/.exec(url.split('?')[0]!);
      if (!hit) return harnessFetch(input, init);
      const path = hit[1] ?? '';
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({data}), {status, headers: {'content-type': 'application/json'}});
      if (path === '/usage') return ok(usage);
      if (path === '/uploads') {
        const body = JSON.parse(String(init?.body)) as {name: string; contentType: string; size: number};
        const id = `file_${String(++fileSeq).padStart(26, '0')}`;
        stored.set(id, {contentType: body.contentType, size: body.size});
        return ok({file: {id, ...body, visibility: 'private', status: 'pending'}, upload: {method: 'PUT', url: `https://store.example/${id}`, headers: {}, expiresAt: ''}}, 201);
      }
      const done = /^\/(file_[0-9a-z]+)\/complete$/.exec(path);
      if (done) return ok({file: {id: done[1], name: 'x', ...stored.get(done[1]!), status: 'ready'}});
      const link = /^\/(file_[0-9a-z]+)\/url$/.exec(path);
      if (link) return ok({url: `https://store.example/${link[1]}?sig=1`, expiresAt: new Date().toISOString()});
      if (/^\/(file_[0-9a-z]+)\/delete$/.test(path)) return ok({deleted: true});
      return new Response('{}', {status: 404});
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });
  afterEach(() => {
    usage = {usedBytes: 0, limitBytes: null, onExceed: 'block', maxFileBytes: 5 * 1024 ** 3};
  });

  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.81');
    ada = await signedIn(app, 'ada@example.test', undefined, '203.0.113.82');
    meg = await signedIn(app, 'meg@example.test', undefined, '203.0.113.83');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.84');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.85');
    let vicId: number;
    let bobId: number;
    [annId, adaId, megId, vicId, bobId] = await Promise.all(['ann', 'ada', 'meg', 'vic', 'bob'].map(u => userId(`${u}@example.test`)));
    await db.user.update({where: {id: megId}, data: {name: 'meg@example.test'}}); // a name that IS an address
    wsA = (
      await db.workspace.create({
        data: {
          name: 'Alpha', slug: 'alpha', plan: 'team', createdBy: annId, memberCount: 4,
          members: {create: [{userId: annId, role: 'owner'}, {userId: adaId, role: 'admin'}, {userId: megId, role: 'member'}, {userId: vicId, role: 'viewer'}]},
        },
        select: {id: true},
      })
    ).id;
    wsB = (await db.workspace.create({data: {name: 'Beta', slug: 'beta', plan: 'team', createdBy: bobId, memberCount: 1, members: {create: [{userId: bobId, role: 'owner'}]}}, select: {id: true}})).id;
    n = 0;
  });

  const makeDemo = async () => {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.89');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({where: {slug: 'demo-read-only'}, create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'Store demo.'}, update: {}, select: {id: true}});
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    return demo;
  };

  /** A board with one card holding a ready file attachment (and a link), straight in the database. */
  async function boardWithFile(ws: number, by: number, extra: J = {}) {
    const board = await db.board.create({data: {workspaceId: ws, name: 'Roadmap', visibility: 'workspace', bgKind: 'color', rev: 1n, createdBy: by, ...extra}, select: {id: true}});
    const lane = await db.lane.create({data: {workspaceId: ws, boardId: board.id, name: 'To do', position: 'a0', updatedRev: 1n}, select: {id: true}});
    const c = await db.card.create({data: {workspaceId: ws, boardId: board.id, laneId: lane.id, number: 1, title: 'Logo: v2', position: 'a0', updatedRev: 1n, createdBy: by}, select: {id: true}});
    const file = await db.attachment.create({data: {workspaceId: ws, cardId: c.id, fileId: `file_${String(++fileSeq).padStart(26, '0')}`, name: 'logo.png', contentType: 'image/png', size: 1234, ready: true, uploadedBy: by}, select: {id: true}});
    await db.attachment.create({data: {workspaceId: ws, cardId: c.id, url: 'https://example.com/spec', name: 'Spec', ready: true, uploadedBy: by}});
    return {board: board.id, card: c.id, file: file.id};
  }

  async function readyExport(ws: number, by: number) {
    return db.workspaceExport.create({
      data: {workspaceId: ws, requestedBy: by, status: 'ready', fileId: `file_${String(++fileSeq).padStart(26, '0')}`, sizeBytes: 10, boards: 1, cards: 1, expiresAt: new Date(Date.now() + 86_400_000), finishedAt: new Date()},
      select: {id: true},
    });
  }

  /* ---------------------------------------------------------------- export */

  it('the export JSON names each file attachment by id and ZIP path; a link keeps its address', async () => {
    const f = await boardWithFile(wsA, annId);
    const built = await buildWorkspaceExport(db, wsA);
    const json = JSON.parse(Buffer.concat(built.parts.map(p => Buffer.from(p))).toString('utf8')) as J;
    expect(json.cards[0].attachments).toEqual([
      {id: f.file, name: 'logo.png', size: 1234, type: 'image/png', zipPath: 'files/Roadmap/1-Logo_ v2/logo.png'},
      {name: 'Spec', size: 0, type: '', url: 'https://example.com/spec'},
    ]);
  });

  it('file links: the requester only, owners and admins, Team; another workspace 404; signed out 401', async () => {
    const f = await boardWithFile(wsA, annId);
    const mine = await readyExport(wsA, adaId);
    const url = (ws = wsA, id = mine.id) => `/site-api/workspaces/${ws}/export/${id}/file-links`;
    const anon = new Browser(app);
    expect((await anon.post(url(), {ids: [f.file]})).status).toBe(401);
    expect((await bob.post(url(), {ids: [f.file]})).status).toBe(404);
    expect((await bob.post(url(wsB), {ids: [f.file]})).status).toBe(404); // ada's export is not in B
    expect((await vic.post(url(), {ids: [f.file]})).status).toBe(403);
    expect((await meg.post(url(), {ids: [f.file]})).status).toBe(403);
    expect((await ann.post(url(), {ids: [f.file]})).status).toBe(404); // another admin's export
    const res = await ada.post(url(), {ids: [f.file]});
    expect(res.status).toBe(200);
    expect(res.json).toEqual({links: [{id: f.file, url: expect.stringMatching(/^https:\/\/store\.example\/file_/)}], missing: []});
    expect(res.headers.get('cache-control')).toContain('no-store');
    const link = await ada.get(`/site-api/workspaces/${wsA}/export/${mine.id}/link`);
    expect(link.status).toBe(200);
    expect(link.json.url).toMatch(/^https:\/\/store\.example\//);
    expect((await ada.post(url(), {ids: []})).status).toBe(422);
    expect((await ada.post(url(), {ids: Array.from({length: 21}, (_, i) => i + 1)})).status).toBe(422);
    // Below Team: refused with the plan's code.
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    expect((await ada.post(url(), {ids: [f.file]})).json.error).toBe('plan_feature');
  });

  it('a file the requester cannot read, of another workspace, a link or not ready is never served', async () => {
    const a = await boardWithFile(wsA, annId);
    const b = await boardWithFile(wsB, (await userId('bob@example.test'))!);
    // Another person's Inbox board in A: nobody else may read it, an admin included.
    const inbox = await boardWithFile(wsA, megId, {inboxOf: megId, visibility: 'private'});
    const link = await db.attachment.findFirstOrThrow({where: {cardId: a.card, fileId: null}, select: {id: true}});
    const pending = await db.attachment.create({data: {workspaceId: wsA, cardId: a.card, fileId: `file_${String(++fileSeq).padStart(26, '0')}`, name: 'p.png', contentType: 'image/png', size: 1, ready: false, uploadedBy: annId}, select: {id: true}});
    const exp = await readyExport(wsA, annId);
    const res = await ann.post(`/site-api/workspaces/${wsA}/export/${exp.id}/file-links`, {ids: [a.file, b.file, inbox.file, link.id, pending.id]});
    expect(res.status).toBe(200);
    expect(res.json.links.map((l: J) => l.id)).toEqual([a.file]);
    expect(res.json.missing).toEqual([b.file, inbox.file, link.id, pending.id]);
    // An expired export unlocks nothing.
    await db.workspaceExport.update({where: {id: exp.id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await ann.post(`/site-api/workspaces/${wsA}/export/${exp.id}/file-links`, {ids: [a.file]})).status).toBe(404);
  });

  /* ---------------------------------------------------------------- import */

  const key = () => `import-files-${String(++n).padStart(4, '0')}`;
  /** A new board made by a CSV import of `by`, with cards r1, r2. */
  async function imported(b: Browser, source = 'csv') {
    const importId = key();
    const start = await b.post(`/site-api/workspaces/${wsA}/import/cards/start`, {importId, source, name: 'From ZIP', lanes: [{ext: 'l1', name: 'Todo'}], labels: [], people: [], totalCards: 2});
    expect(start.status).toBe(201);
    const board = start.json.board.id as number;
    expect((await b.post(`/site-api/boards/${board}/import/cards`, {importId, cards: [card('r1'), card('r2')]})).status).toBe(200);
    return {importId, board};
  }
  const file = (importId: string, extra: J = {}) => ({importId, ext: 'r1', key: fileKey('r1', 'files/a.png'), name: 'a.png', contentType: 'image/png', size: 2048, ...extra});

  it('check: members up, the plan file size, 5,000 files and 5 GB, the storage left; viewer 403, another workspace 404', async () => {
    const url = `/site-api/workspaces/${wsA}/import/files/check`;
    expect((await new Browser(app).post(url, {files: 1, bytes: 1})).status).toBe(401);
    expect((await bob.post(url, {files: 1, bytes: 1})).status).toBe(404);
    expect((await vic.post(url, {files: 1, bytes: 1})).status).toBe(403);
    const okRes = await meg.post(url, {files: 3, bytes: 3000});
    expect(okRes.status).toBe(200);
    expect(okRes.json.maxFileBytes).toBeGreaterThan(0);
    expect((await meg.post(url, {files: 5001, bytes: 1})).json.error).toBe('import_files_too_many');
    expect((await meg.post(url, {files: 1, bytes: 5 * 1024 ** 3 + 1})).json.error).toBe('import_files_too_big');
    usage = {usedBytes: 900, limitBytes: 1000, onExceed: 'block', maxFileBytes: 5 * 1024 ** 3};
    const full = await meg.post(url, {files: 1, bytes: 200});
    expect(full.status).toBe(507);
    expect(full.json.error).toBe('storage_full');
    expect((await meg.post(url, {files: 0, bytes: 1})).status).toBe(422);
  });

  it('a file of an import: the normal upload, completed, idempotent on retry, never twice on a card', async () => {
    const {importId, board} = await imported(meg, 'lanefold');
    const grant = await meg.post(`/site-api/boards/${board}/import/files`, file(importId));
    expect(grant.status).toBe(201);
    expect(grant.json.upload.url).toMatch(/^https:\/\/store\.example\//);
    expect(JSON.stringify(grant.json)).not.toMatch(EMAIL);
    // Not completed yet: a retry replaces the unfinished row (one row, a new upload).
    const again = await meg.post(`/site-api/boards/${board}/import/files`, file(importId));
    expect(again.status).toBe(201);
    expect(await db.attachment.count({where: {importId}})).toBe(1);
    // The EXISTING complete step finishes it (counters, activity, cover).
    const done = await meg.post(`/site-api/attachments/${again.json.attachmentId}/complete`);
    expect(done.status).toBe(200);
    const row = await db.attachment.findUniqueOrThrow({where: {id: again.json.attachmentId}, select: {ready: true, importFile: true, card: {select: {externalId: true, attachmentCount: true}}}});
    expect(row).toEqual({ready: true, importFile: fileKey('r1', 'files/a.png'), card: {externalId: 'r1', attachmentCount: 1}});
    // A retried import: done, nothing uploaded.
    const retry = await meg.post(`/site-api/boards/${board}/import/files`, file(importId));
    expect(retry.status).toBe(200);
    expect(retry.json).toEqual({attachmentId: again.json.attachmentId, done: true});
    expect(await db.attachment.count({where: {importId}})).toBe(1);
    // Another file key on the same card is another attachment.
    expect((await meg.post(`/site-api/boards/${board}/import/files`, file(importId, {key: fileKey('r1', 'files/b.png'), name: 'b.png'}))).status).toBe(201);
  });

  it('refuses: signed out 401, another workspace 404, a viewer 403, the demo admin 403, another person\'s import 404, an unknown card 404', async () => {
    const {importId, board} = await imported(meg);
    const url = `/site-api/boards/${board}/import/files`;
    expect((await new Browser(app).post(url, file(importId))).status).toBe(401);
    expect((await bob.post(url, file(importId))).status).toBe(404);
    // The new board is private: give vic a viewer seat so the refusal is the viewer's 403, not "not found".
    await db.boardMember.create({data: {boardId: board, workspaceId: wsA, userId: (await userId('vic@example.test'))!, role: 'viewer'}});
    expect((await vic.post(url, file(importId))).status).toBe(403);
    const demo = await makeDemo();
    expect((await demo.post(url, file(importId))).status).toBe(403);
    // ann (owner, may write the board) cannot use meg's import key: the start record is meg's.
    expect((await ann.post(url, file(importId))).status).toBe(404);
    expect((await meg.post(url, file(importId, {ext: 'nope'}))).status).toBe(404);
    // A board of another import: the key names its own board only.
    const other = await imported(meg);
    expect((await meg.post(`/site-api/boards/${other.board}/import/files`, file(importId))).status).toBe(404);
    expect(await db.attachment.count({where: {importId}})).toBe(0);
  });

  it('the server re-checks every file: type, the plan file size, the import totals, the card cap', async () => {
    const {importId, board} = await imported(meg);
    const url = `/site-api/boards/${board}/import/files`;
    expect((await meg.post(url, file(importId, {contentType: 'image/svg+xml', name: 'x.svg'}))).status).toBe(422);
    expect((await meg.post(url, file(importId, {contentType: 'text/html', name: 'x.html'}))).status).toBe(422);
    expect((await meg.post(url, file(importId, {key: 'not-a-key'}))).status).toBe(422);
    expect((await meg.post(url, file(importId, {size: 300 * 1024 * 1024}))).status).toBe(422); // over the 250 MB ceiling
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    const big = await meg.post(url, file(importId, {size: 20 * 1024 * 1024}));
    expect(big.status).toBe(413);
    expect(big.json.error).toBe('file_too_large');
    // 5 GB per import, counted from what the import already holds.
    const cardId = (await db.card.findFirstOrThrow({where: {boardId: board, externalId: 'r2'}, select: {id: true}})).id;
    await db.attachment.create({data: {workspaceId: wsA, cardId, fileId: `file_${String(++fileSeq).padStart(26, '0')}`, name: 'huge.mp4', contentType: 'video/mp4', size: 2_147_000_000, ready: true, uploadedBy: megId, importId, importFile: fileKey('r2', 'h1')}});
    await db.attachment.create({data: {workspaceId: wsA, cardId, fileId: `file_${String(++fileSeq).padStart(26, '0')}`, name: 'huge2.mp4', contentType: 'video/mp4', size: 2_147_000_000, ready: true, uploadedBy: megId, importId, importFile: fileKey('r2', 'h2')}});
    await db.attachment.create({data: {workspaceId: wsA, cardId, fileId: `file_${String(++fileSeq).padStart(26, '0')}`, name: 'huge3.mp4', contentType: 'video/mp4', size: 1_073_000_000, ready: true, uploadedBy: megId, importId, importFile: fileKey('r2', 'h3')}});
    await db.workspace.update({where: {id: wsA}, data: {plan: 'team'}});
    const over = await meg.post(url, file(importId, {size: 9 * 1024 * 1024}));
    expect(over.status).toBe(413);
    expect(over.json.error).toBe('import_files_too_big');
    // A card holds 50 attachments.
    const other = await imported(meg);
    const c1 = (await db.card.findFirstOrThrow({where: {boardId: other.board, externalId: 'r1'}, select: {id: true}})).id;
    await db.attachment.createMany({data: Array.from({length: 50}, (_, i) => ({workspaceId: wsA, cardId: c1, url: `https://example.com/${i}`, name: `l${i}`, ready: true, uploadedBy: megId}))});
    const full = await meg.post(`/site-api/boards/${other.board}/import/files`, file(other.importId));
    expect(full.status).toBe(409);
    expect(full.json.error).toBe('limit_reached');
  });

  it('an archived board refuses import files', async () => {
    const {importId, board} = await imported(meg);
    await db.board.update({where: {id: board}, data: {archivedAt: new Date()}});
    expect((await meg.post(`/site-api/boards/${board}/import/files`, file(importId))).status).toBe(409);
  });
});
