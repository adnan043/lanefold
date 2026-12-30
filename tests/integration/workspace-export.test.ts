import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {buildWorkspaceExport, runWorkspaceExport, sweepWorkspaceExports, type ExportJobDeps} from '../../src/server/workspace-export';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

type J = Record<string, any>;

const harnessFetch = globalThis.fetch;
/** What the fake files API answers for the storage check (`/files/usage`) and a download link (`/files/<id>/url`). */
let storageCode: string | null = null;
const stubFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.endsWith('/api/site/v1/files/usage')) {
    return storageCode
      ? new Response(JSON.stringify({errors: [{code: storageCode, message: 'Storage is off.'}]}), {status: 402})
      : new Response(JSON.stringify({data: {usedBytes: 0, limitBytes: null, onExceed: 'block', maxFileBytes: 1}}), {status: 200});
  }
  const link = /\/api\/site\/v1\/files\/(file_[0-9a-z]{26})\/url$/.exec(url);
  if (link) return new Response(JSON.stringify({data: {url: `https://files.example.test/${link[1]}?sig=1`, expiresAt: new Date().toISOString()}}), {status: 200});
  return harnessFetch(input, init);
};

/** The start asks for the workspace's name, typed. */
const NAMED = {confirmName: 'Alpha'};

const EMAIL = /[^\s"@]+@[^\s"@]+\.[^\s"@]+/;

/** Workspace export (roadmap item 18): access, Team plan, one at a time, 3 a day, the job's file (real Postgres). */
describe.skipIf(!DATABASE_URL)('workspace export (integration, real Postgres)', () => {
  let ann: Browser; // owner of A
  let ada: Browser; // admin of A
  let meg: Browser; // member of A
  let vic: Browser; // viewer of A
  let bob: Browser; // owner of B
  let annId: number;
  let adaId: number;
  let megId: number;
  let wsA: number;
  let wsB: number;

  beforeAll(() => {
    configureEnv();
    globalThis.fetch = stubFetch;
  });
  afterAll(async () => {
    globalThis.fetch = harnessFetch;
    await db.$disconnect();
  });
  afterEach(() => {
    storageCode = null;
  });
  beforeEach(async () => {
    await resetDatabase();
    setCacheModeForTests('memory');
    ann = await signedIn(app, 'ann@example.test', undefined, '203.0.113.71');
    ada = await signedIn(app, 'ada@example.test', undefined, '203.0.113.72');
    meg = await signedIn(app, 'meg@example.test', undefined, '203.0.113.73');
    vic = await signedIn(app, 'vic@example.test', undefined, '203.0.113.74');
    bob = await signedIn(app, 'bob@example.test', undefined, '203.0.113.75');
    let vicId: number;
    let bobId: number;
    [annId, adaId, megId, vicId, bobId] = await Promise.all(['ann', 'ada', 'meg', 'vic', 'bob'].map(u => userId(`${u}@example.test`)));
    await db.user.update({where: {id: annId}, data: {name: 'Ann Owner'}});
    await db.user.update({where: {id: megId}, data: {name: 'meg@example.test'}}); // a name that IS an email: never exported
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
  });

  const base = (ws = wsA) => `/site-api/workspaces/${ws}/export`;

  async function makeDemo() {
    const demo = await signedIn(app, 'demo@example.test', undefined, '203.0.113.79');
    const demoId = await userId('demo@example.test');
    const role = await db.role.upsert({where: {slug: 'demo-read-only'}, create: {slug: 'demo-read-only', name: 'Demo (read-only)', description: 'Store demo.'}, update: {}, select: {id: true}});
    await db.userRole.create({data: {userId: demoId, roleId: role.id}});
    await db.workspaceMember.create({data: {workspaceId: wsA, userId: demoId, role: 'admin'}});
    return demo;
  }

  it('owners and admins only: signed out 401, another workspace 404, a member or viewer 403, the demo admin 403', async () => {
    const anon = new Browser(app);
    expect((await anon.get(base())).status).toBe(401);
    expect((await anon.post(base(), NAMED)).status).toBe(401);
    expect((await bob.get(base())).status).toBe(404);
    expect((await bob.post(base(), NAMED)).status).toBe(404);
    expect((await meg.get(base())).status).toBe(403);
    expect((await meg.post(base(), NAMED)).status).toBe(403);
    expect((await vic.post(base(), NAMED)).status).toBe(403);
    const demo = await makeDemo();
    expect((await demo.get(base())).status).toBe(200);
    expect((await demo.post(base(), NAMED)).status).toBe(403);
    expect(await db.workspaceExport.count()).toBe(0);
  });

  it('is a Team feature: Free answers 403 plan_feature, FREE_FOR_ALL unlocks it', async () => {
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    const status = await ann.get(base());
    expect(status.json).toMatchObject({available: false, max: 3, today: 0, running: false, latest: null});
    const locked = await ann.post(base(), NAMED);
    expect(locked.status).toBe(403);
    expect(locked.json.error).toBe('plan_feature');
    await db.workspace.update({where: {id: wsA}, data: {plan: 'pro'}});
    expect((await ann.post(base(), NAMED)).status).toBe(403);
    await db.appSettings.upsert({where: {id: 1}, create: {id: 1, billingMode: 'FREE_FOR_ALL'}, update: {billingMode: 'FREE_FOR_ALL'}});
    const {invalidateAppSettings} = await import('../../src/server/entitlements');
    await invalidateAppSettings();
    try {
      await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
      expect((await ann.post(base(), NAMED)).status).toBe(202);
    } finally {
      await db.appSettings.update({where: {id: 1}, data: {billingMode: 'PAID'}});
      await invalidateAppSettings();
    }
  });

  it('one at a time, 3 a day, and 503 when storage is not set up', async () => {
    storageCode = 'E_STORAGE_OFF';
    const off = await ann.post(base(), NAMED);
    expect(off.status).toBe(503);
    expect(off.json.error).toBe('export_unavailable');
    storageCode = null;
    const first = await ann.post(base(), NAMED);
    expect(first.status).toBe(202);
    expect(first.json.export).toMatchObject({status: 'queued'});
    expect((await ada.post(base(), NAMED)).status).toBe(409);
    await db.workspaceExport.updateMany({where: {workspaceId: wsA}, data: {status: 'failed', error: 'x'}});
    expect((await ada.post(base(), NAMED)).status).toBe(202);
    await db.workspaceExport.updateMany({where: {workspaceId: wsA}, data: {status: 'failed', error: 'x'}});
    expect((await ada.post(base(), NAMED)).status).toBe(202);
    await db.workspaceExport.updateMany({where: {workspaceId: wsA}, data: {status: 'failed', error: 'x'}});
    const daily = await ann.post(base(), NAMED);
    expect(daily.status).toBe(429);
    expect(daily.json.error).toBe('export_daily_limit');
    // Another workspace's day is its own.
    expect((await bob.post(base(wsB), {confirmName: 'Beta'})).status).toBe(202);
    // A start long ago whose job was lost does not block forever.
    await db.workspaceExport.updateMany({where: {workspaceId: wsB}, data: {status: 'queued', createdAt: new Date(Date.now() - 3_600_000)}});
    expect((await bob.post(base(wsB), {confirmName: 'Beta'})).status).toBe(202);
  });

  /** A workspace with every kind of row the file covers. */
  async function seed() {
    const board = await db.board.create({data: {workspaceId: wsA, name: 'Main', visibility: 'private', createdBy: annId, voting: true}, select: {id: true}});
    const old = await db.board.create({data: {workspaceId: wsA, name: 'Old', archivedAt: new Date(), createdBy: annId}, select: {id: true}});
    const inbox = await db.board.create({data: {workspaceId: wsA, name: 'Inbox', inboxOf: megId, createdBy: megId}, select: {id: true}});
    const otherWs = await db.board.create({data: {workspaceId: wsB, name: 'Theirs', createdBy: annId}, select: {id: true}});
    const lane = await db.lane.create({data: {boardId: board.id, workspaceId: wsA, name: 'Todo', position: 'a0'}, select: {id: true}});
    const oldLane = await db.lane.create({data: {boardId: old.id, workspaceId: wsA, name: 'Done', position: 'a0'}, select: {id: true}});
    const inboxLane = await db.lane.create({data: {boardId: inbox.id, workspaceId: wsA, name: 'Mine', position: 'a0'}, select: {id: true}});
    const theirLane = await db.lane.create({data: {boardId: otherWs.id, workspaceId: wsB, name: 'X', position: 'a0'}, select: {id: true}});
    const label = await db.label.create({data: {boardId: board.id, workspaceId: wsA, name: 'Bug', colorHex: '#FF0000'}, select: {id: true}});
    const field = await db.customField.create({data: {boardId: board.id, workspaceId: wsA, name: 'Owner', type: 'person'}, select: {id: true}});
    await db.flow.create({data: {boardId: board.id, workspaceId: wsA, name: 'Auto', triggerKind: 'card_moved', config: {actions: []}}});
    const mk = (title: string, laneId: number, boardId: number, ws = wsA, extra: J = {}) =>
      db.card.create({data: {workspaceId: ws, boardId, laneId, title, position: `a${title.length}${Math.random().toString(36).slice(2, 6)}`, ...extra}, select: {id: true}});
    const parent = await mk('Parent', lane.id, board.id, wsA, {voteCount: 2, priority: 'high'});
    const child = await mk('Child', lane.id, board.id, wsA, {parentCardId: parent.id});
    const archived = await mk('Archived', oldLane.id, old.id, wsA, {archivedAt: new Date()});
    await mk('Private note', inboxLane.id, inbox.id);
    const theirs = await mk('Theirs', theirLane.id, otherWs.id, wsB);
    await db.cardLabel.create({data: {cardId: parent.id, labelId: label.id}});
    await db.cardMember.createMany({data: [{cardId: parent.id, userId: annId, workspaceId: wsA}, {cardId: parent.id, userId: megId, workspaceId: wsA}]});
    await db.cardFieldValue.create({data: {cardId: parent.id, fieldId: field.id, workspaceId: wsA, personId: annId}});
    await db.cardLink.create({data: {workspaceId: wsA, cardId: parent.id, linkedCardId: archived.id, kind: 'relates'}});
    await db.cardLink.create({data: {workspaceId: wsA, cardId: child.id, linkedCardId: theirs.id, kind: 'relates'}});
    await db.cardMirror.create({data: {workspaceId: wsA, cardId: parent.id, boardId: old.id, laneId: oldLane.id, position: 'b0'}});
    const cl = await db.checklist.create({data: {cardId: parent.id, workspaceId: wsA, title: 'Steps', position: 'a0'}, select: {id: true}});
    await db.checklistItem.create({data: {checklistId: cl.id, workspaceId: wsA, text: 'one', position: 'a0', assigneeId: megId, doneAt: new Date()}});
    await db.comment.create({data: {cardId: parent.id, workspaceId: wsA, authorId: annId, bodyMd: 'Looks good'}});
    await db.comment.create({data: {cardId: parent.id, workspaceId: wsA, authorId: megId, bodyMd: 'Thanks'}});
    await db.attachment.createMany({
      data: [
        {workspaceId: wsA, cardId: parent.id, fileId: 'file_aaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'spec.pdf', contentType: 'application/pdf', size: 1234, ready: true, uploadedBy: annId},
        {workspaceId: wsA, cardId: parent.id, url: 'https://example.com/doc', name: 'Doc', ready: true, uploadedBy: annId},
      ],
    });
    return {board: board.id, old: old.id, inbox: inbox.id, parent: parent.id, child: child.id, archived: archived.id, label: label.id, field: field.id, lane: lane.id, oldLane: oldLane.id};
  }

  it('the job writes one file of every shared board (archived too), with no email anywhere, and emails the requester', async () => {
    const s = await seed();
    const start = await ann.post(base(), NAMED);
    expect(start.status).toBe(202);
    const id = start.json.export.id as number;
    let bytes = '';
    const sent: J[] = [];
    const queued: number[] = [];
    const deps: ExportJobDeps = {
      siteUrl: 'https://site.example.test',
      upload: async (_url, name, parts, size, keep) => {
        expect(name).toMatch(/^lanefold-alpha-\d{4}-\d{2}-\d{2}\.json$/);
        bytes = Buffer.concat(parts.map(p => Buffer.from(p))).toString('utf8');
        expect(Buffer.byteLength(bytes)).toBe(size);
        await keep('file_bbbbbbbbbbbbbbbbbbbbbbbbbb');
        return {ok: true, fileId: 'file_bbbbbbbbbbbbbbbbbbbbbbbbbb'};
      },
      send: (async (_origin: string, input: J) => {
        sent.push(input);
        return {ok: true, test: true, messages: []};
      }) as never,
      queueEmail: async (_url, e) => void queued.push(e),
    };
    await runWorkspaceExport(db, {e: id}, {attempt: 1, maxAttempts: 3}, deps);
    const file = JSON.parse(bytes) as J;
    expect(file).toMatchObject({format: 'lanefold.workspace.v1', workspace: {name: 'Alpha'}, truncated: false, counts: {boards: 2, cards: 3}});
    expect((file.boards as J[]).map(b => b.name)).toEqual(['Main', 'Old']);
    const main = (file.boards as J[])[0]!;
    expect(main).toMatchObject({visibility: 'private', voting: true, lists: [{id: s.lane, name: 'Todo'}], labels: [{id: s.label, name: 'Bug'}], customFields: [{id: s.field, name: 'Owner', type: 'person'}], flows: [{name: 'Auto', trigger: 'card_moved', enabled: true}]});
    expect((file.boards as J[])[1]).toMatchObject({archived: true});
    const cards = Object.fromEntries((file.cards as J[]).map(c => [c.id, c]));
    expect(Object.keys(cards).map(Number).sort((a, b) => a - b)).toEqual([s.parent, s.child, s.archived].sort((a, b) => a - b));
    expect(cards[s.parent]).toMatchObject({
      board: s.board, list: s.lane, title: 'Parent', priority: 'high', votes: 2, parent: null, labels: ['Bug'],
      links: [{kind: 'relates', card: s.archived}], mirrors: [{board: s.old, list: s.oldLane}],
      fields: [{field: s.field, value: {person: 'Ann Owner'}}],
      checklists: [{title: 'Steps', items: [{text: 'one', done: true, assignee: 'Member'}]}],
      attachments: [{name: 'spec.pdf', size: 1234, type: 'application/pdf'}, {name: 'Doc', url: 'https://example.com/doc'}],
    });
    expect([...cards[s.parent]!.assignees].sort()).toEqual(['Ann Owner', 'Member']);
    expect((cards[s.parent]!.comments as J[]).map(c => c.author)).toEqual(['Ann Owner', 'Member']);
    expect(cards[s.child]).toMatchObject({parent: s.parent, links: []}); // the link to another workspace's card is left out
    expect(cards[s.archived]).toMatchObject({archived: true});
    // Never an email address, never a stored file's id, never the Inbox.
    expect(bytes).not.toMatch(EMAIL);
    expect(bytes).not.toContain('file_aaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(bytes).not.toContain('Private note');
    expect(bytes).not.toContain('Theirs');

    const row = await db.workspaceExport.findUniqueOrThrow({where: {id}});
    expect(row).toMatchObject({status: 'ready', fileId: 'file_bbbbbbbbbbbbbbbbbbbbbbbbbb', boards: 2, cards: 3, truncated: false, emailProblem: 'pending'});
    // The email is a job of its own; while it waits, Settings shows no problem.
    expect([queued, sent]).toEqual([[id], []]);
    expect((await ann.get(base())).json.latest).toMatchObject({status: 'ready', emailProblem: null});
    const again: ExportJobDeps = {...deps, upload: async () => { throw new Error('must not run'); }};
    await runWorkspaceExport(db, {e: id}, {attempt: 1, maxAttempts: 3}, again);
    expect((await db.workspaceExport.findUniqueOrThrow({where: {id}})).emailProblem).toBeNull();
    expect(row.expiresAt!.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({to: 'ann@example.test', idempotencyKey: `workspace-export-${id}`});
    expect(String(sent[0]!.text)).toContain('/app/settings/import-export');

    // A second run of the same job changes nothing (at-least-once).
    await runWorkspaceExport(db, {e: id}, {attempt: 2, maxAttempts: 3}, again);
    expect(sent).toHaveLength(1);

    // Status and download: the requester only; another admin sees no link; another workspace 404.
    const status = await ann.get(base());
    expect(status.json.latest).toMatchObject({id, status: 'ready', boards: 2, cards: 3});
    expect(JSON.stringify(status.json)).not.toContain('file_');
    expect((await ada.get(base())).json.latest).toBeNull();
    const dl = await ann.get(`${base()}/${id}/download`);
    expect(dl.status).toBe(302);
    expect(dl.headers.get('location')).toBe('https://files.example.test/file_bbbbbbbbbbbbbbbbbbbbbbbbbb?sig=1');
    expect((await ada.get(`${base()}/${id}/download`)).status).toBe(404);
    expect((await meg.get(`${base()}/${id}/download`)).status).toBe(403);
    expect((await bob.get(`${base(wsB)}/${id}/download`)).status).toBe(404);

    // After 7 days: no download, and the cleanup deletes the row and queues the file.
    await db.workspaceExport.update({where: {id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await ann.get(`${base()}/${id}/download`)).status).toBe(404);
    expect(await sweepWorkspaceExports(db)).toBe(1);
    expect(await db.workspaceExport.count({where: {id}})).toBe(0);
    expect(await db.fileDeletion.count({where: {fileId: 'file_bbbbbbbbbbbbbbbbbbbbbbbbbb'}})).toBe(1);
  });

  it('pages cards with a cursor and stops cleanly at the card or byte budget', async () => {
    const s = await seed();
    for (let i = 0; i < 30; i++) await db.card.create({data: {workspaceId: wsA, boardId: s.board, laneId: s.lane, title: `Bulk ${i}`, descriptionMd: 'x'.repeat(200), position: `c${String(i).padStart(3, '0')}`}});
    const all = await buildWorkspaceExport(db, wsA);
    expect(all).toMatchObject({cards: 33, truncated: false});
    const few = await buildWorkspaceExport(db, wsA, {maxCards: 5});
    const fewFile = JSON.parse(Buffer.concat(few.parts.map(p => Buffer.from(p))).toString('utf8'));
    expect(fewFile).toMatchObject({truncated: true, counts: {cards: 5}});
    expect(fewFile.cards).toHaveLength(5);
    const small = await buildWorkspaceExport(db, wsA, {maxBytes: 6000});
    const smallFile = JSON.parse(Buffer.concat(small.parts.map(p => Buffer.from(p))).toString('utf8'));
    expect(smallFile.truncated).toBe(true);
    expect(small.bytes).toBeLessThanOrEqual(6000);
    expect(smallFile.cards.length).toBe(small.cards);
    expect(small.cards).toBeLessThan(33);
  });

  it('the job refuses a requester who is no longer an admin, a plan without the feature, and storage that is off', async () => {
    await seed();
    const mkRow = async () => (await db.workspaceExport.create({data: {workspaceId: wsA, requestedBy: adaId}, select: {id: true}})).id;
    const never: ExportJobDeps = {siteUrl: 'https://site.example.test', upload: async () => { throw new Error('must not run'); }};
    let id = await mkRow();
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: wsA, userId: adaId}}, data: {role: 'member'}});
    await runWorkspaceExport(db, {e: id}, undefined, never);
    expect(await db.workspaceExport.findUniqueOrThrow({where: {id}, select: {status: true, error: true}})).toEqual({status: 'failed', error: 'forbidden'});
    await db.workspaceMember.update({where: {workspaceId_userId: {workspaceId: wsA, userId: adaId}}, data: {role: 'admin'}});
    id = await mkRow();
    await db.workspace.update({where: {id: wsA}, data: {plan: 'free'}});
    await runWorkspaceExport(db, {e: id}, undefined, never);
    expect(await db.workspaceExport.findUniqueOrThrow({where: {id}, select: {status: true, error: true}})).toEqual({status: 'failed', error: 'plan_feature'});
    await db.workspace.update({where: {id: wsA}, data: {plan: 'team'}});
    id = await mkRow();
    await runWorkspaceExport(db, {e: id}, undefined, {siteUrl: 'https://site.example.test', upload: async () => ({ok: false, retry: false, code: 'storage_unavailable'})});
    expect(await db.workspaceExport.findUniqueOrThrow({where: {id}, select: {status: true, error: true}})).toEqual({status: 'failed', error: 'storage_unavailable'});
    await expect(runWorkspaceExport(db, {e: 'x'})).rejects.toThrow();
  });

  it('starting asks for a confirmed email and the workspace name, typed', async () => {
    expect((await ann.post(base())).status).toBe(422);
    const wrong = await ann.post(base(), {confirmName: 'alpha'});
    expect(wrong.status).toBe(422);
    expect(wrong.json.fields).toHaveProperty('confirmName');
    await db.user.update({where: {id: annId}, data: {emailVerifiedAt: null}});
    const unconfirmed = await ann.post(base(), NAMED);
    expect([unconfirmed.status, unconfirmed.json.error]).toEqual([403, 'email_unverified']);
    expect(await db.workspaceExport.count()).toBe(0);
  });

  it('a busy email is tried again with the same key, then given up on the row; the export stays ready', async () => {
    const ready = async () =>
      (await db.workspaceExport.create({data: {workspaceId: wsA, requestedBy: annId, status: 'ready', fileId: 'file_cccccccccccccccccccccccccc', emailProblem: 'pending', expiresAt: new Date(Date.now() + 86_400_000)}, select: {id: true}})).id;
    const id = await ready();
    const keys: string[] = [];
    const busy: ExportJobDeps = {
      siteUrl: 'https://site.example.test',
      send: (async (_o: string, input: J) => {
        keys.push(input.idempotencyKey as string);
        return {ok: false, problem: 'try_later', code: 'X', status: 503, message: 'busy'};
      }) as never,
    };
    const state = () => db.workspaceExport.findUniqueOrThrow({where: {id}, select: {status: true, emailProblem: true}});
    await expect(runWorkspaceExport(db, {e: id}, {attempt: 1, maxAttempts: 3}, busy)).rejects.toThrow();
    expect(await state()).toEqual({status: 'ready', emailProblem: 'pending'});
    await runWorkspaceExport(db, {e: id}, {attempt: 3, maxAttempts: 3}, busy);
    expect(await state()).toEqual({status: 'ready', emailProblem: 'try_later'});
    expect(new Set(keys)).toEqual(new Set([`workspace-export-${id}`]));
  });

  it('stops at its time budget while it is still listing boards', async () => {
    await seed();
    let at = 0;
    const built = await buildWorkspaceExport(db, wsA, {budgetMs: 10, now: () => (at += 6)});
    expect(JSON.parse(Buffer.concat(built.parts.map(p => Buffer.from(p))).toString('utf8'))).toMatchObject({truncated: true, counts: {cards: 0}});
  });
});
