import {strToU8, zipSync} from 'fflate';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {readEntry, readZipIndex, memorySink, ZipWriter, type ZipIndex} from '../../src/app/settings/zip-browser';
import {chunkGenCards, planFromJira, type GenCard, type GenPlan} from '../../src/lib/card-import';
import {parseCsv} from '../../src/lib/csv';
import {exportLayout} from '../../src/lib/export-zip';
import {dropReplacedLinks, jiraFileRefs, matchFiles, trelloFileRefs, type FileMatch, type FileRef} from '../../src/lib/import-files';
import {planFromLanefold, readWorkspace} from '../../src/lib/lanefold-import';
import {chunkCards, parseTrelloExport} from '../../src/lib/trello-import';
import {putFile} from '../../src/platform/files-browser';
import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {buildWorkspaceExport} from '../../src/server/workspace-export';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;
const EMAIL = /[^\s"@]+@[^\s"@]+\.[^\s"@]+/;

/**
 * Item 20, real user journeys end to end through the routes, with the browser's own ZIP code (zip-browser.ts) running in
 * Node and a fake platform storage that keeps the bytes: export with files → ZIP → import into another workspace; Trello
 * JSON + ZIP; Jira CSV + ZIP; a retried import; refusals.
 */
describe.skipIf(!DATABASE_URL)('import and export files: journeys (integration, real Postgres)', () => {
  let ann: Browser; // owner of A (Team)
  let bob: Browser; // owner of B
  let meg: Browser; // member of A
  let annId: number;
  let wsA: number;
  let wsB: number;

  // Fake storage: the platform's files API AND the storage host (GET a link, PUT an upload), bytes kept in memory.
  const harnessFetch = globalThis.fetch;
  const bytes = new Map<string, Uint8Array>();
  const meta = new Map<string, {name: string; contentType: string; size: number}>();
  let seq = 0;
  const newId = () => `file_${String(++seq).padStart(26, '0')}`;
  beforeAll(() => {
    configureEnv();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const ok = (data: unknown, status = 200) => new Response(JSON.stringify({data}), {status, headers: {'content-type': 'application/json'}});
      const store = /^https:\/\/store\.example\/(file_[0-9a-z]+)/.exec(url);
      if (store) {
        const id = store[1]!;
        if ((init?.method ?? 'GET') === 'PUT') {
          bytes.set(id, new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer()));
          return ok({file: {id, ...meta.get(id), status: 'pending'}});
        }
        // A storage link carries no cookie and no extra header (fetchStorageLink): checked here.
        expect(new Headers(init?.headers).has('x-site-session')).toBe(false);
        const b = bytes.get(id);
        return b ? new Response(b as BodyInit, {status: 200}) : new Response('gone', {status: 404});
      }
      const hit = /\/api\/site\/v1\/files(\/.*)?$/.exec(url.split('?')[0]!);
      if (!hit) return harnessFetch(input, init);
      const path = hit[1] ?? '';
      if (path === '/usage') return ok({usedBytes: 0, limitBytes: null, onExceed: 'block', maxFileBytes: 5 * 1024 ** 3});
      if (path === '/uploads') {
        const body = JSON.parse(String(init?.body)) as {name: string; contentType: string; size: number};
        const id = newId();
        meta.set(id, body);
        return ok({file: {id, ...body, visibility: 'private', status: 'pending'}, upload: {method: 'PUT', url: `https://store.example/${id}`, headers: {}, expiresAt: ''}}, 201);
      }
      const done = /^\/(file_[0-9a-z]+)\/complete$/.exec(path);
      if (done) {
        const id = done[1]!;
        const m = meta.get(id)!;
        return ok({file: {id, ...m, size: bytes.get(id)?.length ?? 0, status: 'ready'}});
      }
      const link = /^\/(file_[0-9a-z]+)\/url$/.exec(path);
      if (link) return ok({url: `https://store.example/${link[1]}?sig=1`, expiresAt: new Date().toISOString()});
      if (/\/delete$/.test(path)) return ok({deleted: true});
      return new Response('{}', {status: 404});
    }) as typeof fetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.91');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.92');
    meg = await signedIn(app, 'meg@example.test', undefined, '203.0.113.93');
    const [a, b, m] = await Promise.all(['ann', 'bob', 'meg'].map(u => userId(`${u}@example.test`)));
    annId = a!;
    await db.user.update({where: {id: m!}, data: {name: 'Meg Lane'}});
    await db.user.update({where: {id: b!}, data: {name: 'Meg Lane'}}); // the same name in B: matched there by name
    wsA = (await db.workspace.create({data: {name: 'Alpha', slug: 'alpha', plan: 'team', createdBy: annId, memberCount: 2, members: {create: [{userId: annId, role: 'owner'}, {userId: m!, role: 'member'}]}}, select: {id: true}})).id;
    wsB = (await db.workspace.create({data: {name: 'Beta', slug: 'beta', plan: 'team', createdBy: b!, memberCount: 1, members: {create: [{userId: b!, role: 'owner'}]}}, select: {id: true}})).id;
  });

  const fileOf = (text: string) => strToU8(text);
  async function addFile(ws: number, cardId: number, name: string, type: string, content: Uint8Array) {
    const fileId = newId();
    bytes.set(fileId, content);
    return db.attachment.create({data: {workspaceId: ws, cardId, fileId, name, contentType: type, size: content.length, ready: true, uploadedBy: annId}, select: {id: true}});
  }

  /** What the browser's "Download with files" does, through the same routes and the same ZIP writer. */
  async function downloadWithFiles(b: Browser, ws: number, exportId: number): Promise<{zip: File; skipped: string[]}> {
    const json = await (await fetch((await b.get(`/site-api/workspaces/${ws}/export/${exportId}/link`)).json.url)).blob();
    const layout = exportLayout(JSON.parse(await json.text()))!;
    const sink = memorySink();
    const writer = new ZipWriter(sink);
    await writer.add('workspace.json', json);
    for (const csv of layout.csvs) await writer.add(csv.path, csv.text);
    const skipped: string[] = [];
    for (let i = 0; i < layout.files.length; i += 20) {
      const batch = layout.files.slice(i, i + 20);
      const res = await b.post(`/site-api/workspaces/${ws}/export/${exportId}/file-links`, {ids: batch.map(f => f.id)});
      expect(res.status).toBe(200);
      const urls = new Map<number, string>(res.json.links.map((l: J) => [l.id, l.url]));
      for (const f of batch) {
        const url = urls.get(f.id);
        if (!url) skipped.push(f.path);
        else await writer.add(f.path, await (await fetch(url, {credentials: 'omit'})).blob());
      }
    }
    await writer.end();
    return {zip: new File([sink.blob()], 'export.zip', {type: 'application/zip'}), skipped};
  }

  async function index(zip: File): Promise<ZipIndex> {
    const read = await readZipIndex(zip);
    if (!read.ok) throw new Error(read.refused);
    return read.index;
  }

  /** What the browser's upload runner does for each matched file: the import's file route, PUT, complete. */
  async function uploadAll(b: Browser, board: number, importId: string, zip: ZipIndex, matched: FileMatch[]) {
    const answers: J[] = [];
    for (const m of matched) {
      const blob = await readEntry(zip.file, m.file, m.type);
      const grant = await b.post(`/site-api/boards/${board}/import/files`, {importId, ext: m.ext, key: m.key, name: m.file.name, contentType: m.type, size: m.file.size});
      answers.push(grant.json);
      if (grant.json.done) continue;
      expect(grant.status).toBe(201);
      const put = await putFile(grant.json.upload, blob);
      expect(put.ok).toBe(true);
      expect((await b.post(`/site-api/attachments/${grant.json.attachmentId}/complete`)).status).toBe(200);
    }
    return answers;
  }

  async function importGen(b: Browser, ws: number, source: string, plan: GenPlan, people: string[]) {
    const importId = `journey-${source}-${Math.random().toString(36).slice(2, 10)}`;
    const start = await b.post(`/site-api/workspaces/${ws}/import/cards/start`, {importId, source, name: plan.board.name, lanes: plan.lanes, labels: plan.labels, people, totalCards: plan.cards.length});
    expect(start.status).toBe(201);
    const board = start.json.board.id as number;
    for (const chunk of chunkGenCards(plan.cards as GenCard[])) expect((await b.post(`/site-api/boards/${board}/import/cards`, {importId, cards: chunk})).status).toBe(200);
    return {importId, board};
  }

  const attachmentsOf = (board: number) =>
    db.attachment.findMany({where: {card: {boardId: board}, ready: true, fileId: {not: null}}, select: {name: true, size: true, fileId: true, card: {select: {externalId: true, title: true}}}, orderBy: {id: 'asc'}});

  it('an owner downloads a workspace with files, and that ZIP brings a board back into another workspace with its files on the right cards', async () => {
    const board = await db.board.create({data: {workspaceId: wsA, name: 'Launch', visibility: 'workspace', bgKind: 'color', rev: 1n, createdBy: annId}, select: {id: true}});
    const lane = await db.lane.create({data: {workspaceId: wsA, boardId: board.id, name: 'Doing', position: 'a0', updatedRev: 1n}, select: {id: true}});
    const c1 = await db.card.create({data: {workspaceId: wsA, boardId: board.id, laneId: lane.id, number: 1, title: 'Logo', position: 'a0', updatedRev: 1n, createdBy: annId}, select: {id: true}});
    const c2 = await db.card.create({data: {workspaceId: wsA, boardId: board.id, laneId: lane.id, number: 2, title: 'Brief: v2', position: 'a1', updatedRev: 1n, createdBy: annId}, select: {id: true}});
    await db.cardMember.create({data: {workspaceId: wsA, cardId: c1.id, userId: (await userId('meg@example.test'))!}});
    await addFile(wsA, c1.id, 'logo.png', 'image/png', fileOf('PNG-LOGO-BYTES'));
    await addFile(wsA, c1.id, 'logo.png', 'image/png', fileOf('PNG-LOGO-SECOND'));
    await addFile(wsA, c2.id, 'brief.pdf', 'application/pdf', fileOf('%PDF-brief'));
    // The export job's file, then a ready export of ann's.
    const built = await buildWorkspaceExport(db, wsA);
    const jsonId = newId();
    bytes.set(jsonId, new Uint8Array(Buffer.concat(built.parts.map(p => Buffer.from(p)))));
    const exp = await db.workspaceExport.create({data: {workspaceId: wsA, requestedBy: annId, status: 'ready', fileId: jsonId, sizeBytes: built.bytes, boards: 1, cards: 2, expiresAt: new Date(Date.now() + 86_400_000), finishedAt: new Date()}, select: {id: true}});

    const {zip, skipped} = await downloadWithFiles(ann, wsA, exp.id);
    expect(skipped).toEqual([]);
    const idx = await index(zip);
    // The ZIP's layout and the manifest in its JSON.
    expect(idx.files.map(f => f.path)).toEqual(['workspace.json', 'boards/Launch.csv', 'files/Launch/1-Logo/logo.png', 'files/Launch/1-Logo/logo (2).png', 'files/Launch/2-Brief_ v2/brief.pdf']);
    expect(idx.files.every(f => f.method === 0)).toBe(true); // STORED
    const wsJson = JSON.parse(await (await readEntry(zip, idx.files[0]!, 'application/json')).text());
    expect(wsJson.cards.flatMap((c: J) => c.attachments.map((a: J) => a.zipPath))).toEqual(['files/Launch/1-Logo/logo.png', 'files/Launch/1-Logo/logo (2).png', 'files/Launch/2-Brief_ v2/brief.pdf']);
    const csv = await (await readEntry(zip, idx.files[1]!, 'text/csv')).text();
    expect(csv).toContain('"Meg Lane"');
    for (const f of idx.files) expect(await (await readEntry(zip, f, 'application/octet-stream')).text()).not.toMatch(EMAIL);

    // Bob imports the board "Launch" from that ZIP into his workspace.
    const ws = readWorkspace(wsJson)!;
    const plan = planFromLanefold(ws, board.id, 'Launch (copy)');
    if (!plan.ok) throw new Error('no plan');
    const {importId, board: newBoard} = await importGen(bob, wsB, 'lanefold', plan.plan, plan.people);
    const check = await bob.post(`/site-api/workspaces/${wsB}/import/files/check`, {files: 3, bytes: 100});
    expect(check.status).toBe(200);
    const match = matchFiles(idx.files, plan.files!, check.json.maxFileBytes);
    expect(match.matched.map(m => [m.ext, m.file.path])).toEqual([
      [`c${c1.id}`, 'files/Launch/1-Logo/logo.png'],
      [`c${c1.id}`, 'files/Launch/1-Logo/logo (2).png'],
      [`c${c2.id}`, 'files/Launch/2-Brief_ v2/brief.pdf'],
    ]);
    await uploadAll(bob, newBoard, importId, idx, match.matched);
    const got = await attachmentsOf(newBoard);
    expect(got.map(a => [a.card!.title, a.name, a.size])).toEqual([
      ['Logo', 'logo.png', 14],
      ['Logo', 'logo (2).png', 15],
      ['Brief: v2', 'brief.pdf', 10],
    ]);
    expect(new TextDecoder().decode(bytes.get(got[2]!.fileId!))).toBe('%PDF-brief');
    // Meg Lane is matched by name in B (Bob is named so), never by an address.
    const logo = await db.card.findFirstOrThrow({where: {boardId: newBoard, title: 'Logo'}, select: {members: {select: {userId: true}}}});
    expect(logo.members.length).toBe(1);

    // An interrupted import retried with the same ZIP: everything answers done, nothing is attached twice.
    const again = await uploadAll(bob, newBoard, importId, idx, match.matched);
    expect(again.every(a => a.done === true)).toBe(true);
    expect((await attachmentsOf(newBoard)).length).toBe(3);
  });

  it('a member imports a Trello JSON with a ZIP of its attachments: files land on the matching cards, replace their links, unmatched are listed', async () => {
    const trello = {
      name: 'From Trello',
      lists: [{id: 'list1', name: 'To do', pos: 1}],
      labels: [],
      cards: [
        {id: 'card1', name: 'Design', idList: 'list1', pos: 1, attachments: [{isUpload: true, name: 'mock.png', url: 'https://trello.com/1/cards/card1/attachments/a1/download/mock.png'}, {isUpload: false, name: 'Docs', url: 'https://example.com/docs'}]},
        {id: 'card2', name: 'Copy', idList: 'list1', pos: 2, attachments: [{isUpload: true, name: 'Copy deck', fileName: 'deck.pdf', url: 'https://trello.com/1/cards/card2/attachments/a2/download/deck.pdf'}]},
      ],
      checklists: [],
      actions: [],
    };
    const parsed = parseTrelloExport(trello);
    if (!parsed.ok) throw new Error('not trello');
    const zip = new File([zipSync({'attachments/MOCK.png': strToU8('png!'), 'deck.pdf': strToU8('%PDF'), 'notes.txt': strToU8('?'), '__MACOSX/._deck.pdf': strToU8('x'), '../evil.png': strToU8('x')}) as Uint8Array<ArrayBuffer>], 'files.zip');
    const idx = await index(zip);
    const refs = trelloFileRefs(trello, new Set(parsed.plan.cards.map(c => c.ext)));
    const match = matchFiles(idx.files, refs, 10 * 1024 * 1024);
    expect(match.matched.map(m => [m.ext, m.file.path])).toEqual([
      ['card1', 'attachments/MOCK.png'],
      ['card2', 'deck.pdf'],
    ]);
    expect([...idx.skipped, ...match.skipped]).toEqual([
      {path: '../evil.png', reason: 'unsafe_path'},
      {path: 'notes.txt', reason: 'unmatched'},
    ]);
    // The Trello import, with the matched files' links dropped, then the files.
    const importId = 'journey-trello-0001';
    const start = await meg.post(`/site-api/workspaces/${wsA}/import/trello/start`, {importId, name: parsed.plan.board.name, lanes: parsed.plan.lanes, labels: parsed.plan.labels, totalCards: parsed.plan.cards.length});
    expect(start.status).toBe(201);
    const board = start.json.board.id as number;
    for (const chunk of chunkCards(dropReplacedLinks(parsed.plan.cards, match.matched))) expect((await meg.post(`/site-api/boards/${board}/import/trello/cards`, {importId, cards: chunk})).status).toBe(200);
    await uploadAll(meg, board, importId, idx, match.matched);
    expect((await attachmentsOf(board)).map(a => [a.card!.externalId, a.name])).toEqual([
      ['card1', 'MOCK.png'],
      ['card2', 'deck.pdf'],
    ]);
    // card1 keeps its web link; its Trello download link was replaced by the file.
    const links = await db.attachment.findMany({where: {card: {boardId: board}, fileId: null}, select: {url: true}});
    expect(links.map(l => l.url)).toEqual(['https://example.com/docs']);
  });

  it('a member imports a Jira CSV with a ZIP: files by the Attachment column, ambiguous names skipped, a retry adds nothing', async () => {
    const csv = [
      'Summary,Issue key,Status,Attachment,Attachment',
      'Login bug,WEB-1,To Do,01/Jan/24 10:00 AM;557058:abc;trace.txt;https://x.atlassian.net/secure/attachment/1/trace.txt,01/Jan/24;557058:abc;shot.png;https://x.atlassian.net/secure/attachment/2/shot.png',
      'Signup bug,WEB-2,Done,01/Jan/24;557058:abc;shot.png;https://x.atlassian.net/secure/attachment/3/shot.png,',
    ].join('\n');
    const {rows} = parseCsv(csv, {maxRows: 100, maxCols: 100});
    const plan = planFromJira(rows, 'Jira');
    if (!plan.ok) throw new Error('not jira');
    const refs: FileRef[] = jiraFileRefs(rows, new Set(plan.plan.cards.map(c => c.ext)));
    const idx = await index(new File([zipSync({'trace.txt': strToU8('stack'), 'shot.png': strToU8('png')}) as Uint8Array<ArrayBuffer>], 'jira.zip'));
    const match = matchFiles(idx.files, refs, 10 * 1024 * 1024);
    expect(match.matched.map(m => [m.ext, m.file.name])).toEqual([['WEB-1', 'trace.txt']]);
    expect(match.skipped).toEqual([{path: 'shot.png', reason: 'ambiguous'}]);
    const {importId, board} = await importGen(meg, wsA, 'jira', plan.plan, plan.people);
    await uploadAll(meg, board, importId, idx, match.matched);
    await uploadAll(meg, board, importId, idx, match.matched);
    expect((await attachmentsOf(board)).map(a => [a.card!.externalId, a.name])).toEqual([['WEB-1', 'trace.txt']]);
  });

  it('an outsider, a viewer and the demo admin never get file links or import files', async () => {
    const {importId, board} = await importGen(meg, wsA, 'csv', {board: {name: 'B'}, lanes: [{ext: 'l1', name: 'Todo'}], labels: [], cards: [{ext: 'r1', lane: 'l1', title: 'x', desc: '', due: null, done: false, priority: 'none', labels: [], people: [], parent: null, comments: []}]}, []);
    const body = {importId, ext: 'r1', key: 'f0123456789abcdef', name: 'a.png', contentType: 'image/png', size: 3};
    expect((await bob.post(`/site-api/boards/${board}/import/files`, body)).status).toBe(404);
    const vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.94');
    const vicId = (await userId('vic@example.test'))!;
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: vicId, role: 'viewer'}});
    await db.boardMember.create({data: {boardId: board, workspaceId: wsA, userId: vicId, role: 'viewer'}});
    expect((await vic.post(`/site-api/boards/${board}/import/files`, body)).status).toBe(403);
    const exp = await db.workspaceExport.create({data: {workspaceId: wsA, requestedBy: annId, status: 'ready', fileId: newId(), sizeBytes: 1, boards: 0, cards: 0, expiresAt: new Date(Date.now() + 86_400_000), finishedAt: new Date()}, select: {id: true}});
    expect((await bob.post(`/site-api/workspaces/${wsA}/export/${exp.id}/file-links`, {ids: [1]})).status).toBe(404);
    expect((await vic.post(`/site-api/workspaces/${wsA}/export/${exp.id}/file-links`, {ids: [1]})).status).toBe(403);
    expect((await meg.get(`/site-api/workspaces/${wsA}/export/${exp.id}/link`)).status).toBe(403);
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.95');
    const demoId = (await userId('demo@example.test'))!;
    const role = await db.role.upsert({where: {slug: 'demo-read-only'}, create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'Store demo.'}, update: {}, select: {id: true}});
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    expect((await demo.post(`/site-api/boards/${board}/import/files`, body)).status).toBe(403);
    expect(await db.attachment.count({where: {importId}})).toBe(0);
  });
});
