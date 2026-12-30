import {Prisma, type PrismaClient} from '../generated/prisma/client';
import {DontRetry, type JobInfo, sendJob} from '../platform/background';
import {config} from '../platform/config';
import {looksLikeEmail} from '../lib/card-import';
import {BoardFolders, cardFilePaths} from '../lib/zip-paths';
import {forgetEntitlements, getEntitlements} from './entitlements';
import {completeUpload, createUpload} from './files';
import {deliver, EmailHealth, type Send} from './mail/deliver';
import {escapeHtml} from './mail/templates';
import {membership} from './workspaces';

/**
 * Workspace export (roadmap item 18, docs/product/features/import-export.md): the `workspace-export` job writes ONE JSON
 * file of a workspace (format `lanefold.workspace.v1`) to platform storage, private; a second job of the same list then
 * emails the requester a link to Settings › Import and export, where the Download button makes a 5-minute signed link.
 * Kept 7 days (the hourly
 * `old-data-cleanup` deletes the row; a trigger queues the file for `file-cleanup`).
 *
 * Bounded (performance.md, the 128 MB Worker): boards are read in pages of BOARD_PAGE, cards with a keyset over
 * `cards (workspace_id, id)` in batches of CARD_BATCH with their children side by side (fewer cards at a time when they
 * hold many comments or checklist items: GROUP_CHARS); text is encoded as it goes. The
 * file stops cleanly at MAX_BYTES, MAX_CARDS or BUDGET_MS (`"truncated": true`).
 *
 * Never in the file: anyone's email address (people appear by NAME; a name that looks like an address is `Member`),
 * password data, tokens, webhook endpoints or secrets, share or invite links, session data. Attachments are metadata
 * (name, size, type; a link attachment keeps its address; a file its attachment `id` and `zipPath`, item 20), never file
 * contents or a link to them. Activity is left out.
 */

export const WORKSPACE_EXPORT_LIST = 'workspace-export';

export const EXPORT_RULES = {
  perDay: 3,
  keepDays: 7,
  /** The file's ceiling: the parts and the upload's Blob both sit in the Worker's 128 MB. */
  maxBytes: 30 * 1024 * 1024,
  maxCards: 50_000,
  maxBoards: 1000,
  /**
   * Work time inside the platform's 60 s per run: the upload after it may take 31 s (grant 8, PUT 15, confirm 8). The
   * email is a job of its own.
   */
  budgetMs: 22_000,
  /** A `queued`/`running` export older than this is treated as dead (its job was lost), so a new one may start. */
  staleMinutes: 30,
} as const;

const BOARD_PAGE = 50;
const CARD_BATCH = 250;
const COMMENTS_PER_CARD = 200;
const COMMENT_CHARS = 5000;
const ITEMS_PER_CARD = 2000;
const ITEM_CHARS = 300;
/** Comment and checklist text loaded at once, at most (one card alone may hold 1.6 million characters). */
const GROUP_CHARS = 4_000_000;
/** `email_problem` while the email job has not run yet. */
export const EMAIL_PENDING = 'pending';

export type ExportPayload = {e: number};

/** A person's name as the file shows it: never an email address. */
export const safeName = (name: string | null | undefined): string => {
  const v = (name ?? '').trim();
  return !v || looksLikeEmail(v) ? 'Member' : v;
};

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Encodes as it goes (64 KB of text at a time) and counts the bytes; `parts` is the file. */
class Writer {
  parts: Uint8Array[] = [];
  bytes = 0;
  private pending: string[] = [];
  private pendingLength = 0;
  private enc = new TextEncoder();
  write(s: string) {
    this.pending.push(s);
    this.pendingLength += s.length;
    if (this.pendingLength >= 65_536) this.flush();
  }
  /** Bytes so far, the unencoded text counted at most 3 bytes a character. */
  size() {
    return this.bytes + this.pendingLength * 3;
  }
  flush() {
    if (!this.pending.length) return;
    const b = this.enc.encode(this.pending.join(''));
    this.parts.push(b);
    this.bytes += b.length;
    this.pending = [];
    this.pendingLength = 0;
  }
}

type CardRow = {
  id: number; board_id: number; lane_id: number; number: number | null; title: string; description_md: string; priority: string;
  start_date: Date | null; due_date: Date | null; completed_at: Date | null; archived_at: Date | null; created_at: Date;
  parent_card_id: number | null; vote_count: number; comment_count: number; checklist_total: number;
};

export type BuildOptions = {maxBytes?: number; maxCards?: number; budgetMs?: number; now?: () => number};
export type Built = {parts: Uint8Array[]; bytes: number; boards: number; cards: number; truncated: boolean};

/** Cards in order, split so that the children of one group hold at most `max` characters (a heavier card goes alone). */
export function groupByWeight<T extends {comment_count: number; checklist_total: number}>(rows: T[], max = GROUP_CHARS): T[][] {
  const groups: T[][] = [];
  let weight = 0;
  for (const r of rows) {
    const w = Math.min(r.comment_count, COMMENTS_PER_CARD) * COMMENT_CHARS + Math.min(r.checklist_total, ITEMS_PER_CARD) * ITEM_CHARS;
    const last = groups[groups.length - 1];
    if (last && weight + w <= max) {
      last.push(r);
      weight += w;
    } else {
      groups.push([r]);
      weight = w;
    }
  }
  return groups;
}

/** The whole file of one workspace. Every query has the workspace in its `where`. */
export async function buildWorkspaceExport(db: PrismaClient, workspaceId: number, options: BuildOptions = {}): Promise<Built> {
  const now = options.now ?? Date.now;
  const started = now();
  const maxBytes = options.maxBytes ?? EXPORT_RULES.maxBytes;
  const maxCards = options.maxCards ?? EXPORT_RULES.maxCards;
  const budget = options.budgetMs ?? EXPORT_RULES.budgetMs;
  const out = new Writer();
  const ws = await db.workspace.findUnique({where: {id: workspaceId}, select: {name: true}});
  out.write(`{"format":"lanefold.workspace.v1","exportedAt":${JSON.stringify(new Date(started).toISOString())},"workspace":${JSON.stringify({name: ws?.name ?? ''})},"boards":[`);

  // Boards: every shared board (no personal Inbox), archived ones too, keyset by id.
  const boardIds: number[] = [];
  // Item 20: each board's folder in "Download with files" (the browser names them the same way, in the same order).
  const folders = new BoardFolders();
  let after = 0;
  let truncated = false;
  for (;;) {
    if (now() - started > budget) {
      truncated = true;
      break;
    }
    const boards = await db.board.findMany({
      where: {workspaceId, inboxOf: null, id: {gt: after}},
      orderBy: {id: 'asc'},
      take: Math.min(BOARD_PAGE, EXPORT_RULES.maxBoards - boardIds.length),
      select: {id: true, name: true, visibility: true, archivedAt: true, createdAt: true, cardNumbers: true, voting: true},
    });
    if (!boards.length) break;
    const ids = boards.map(b => b.id);
    const [lanes, labels, fields, flows] = await Promise.all([
      db.lane.findMany({where: {workspaceId, boardId: {in: ids}}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: ids.length * 500, select: {id: true, boardId: true, name: true, archivedAt: true, wipLimit: true, colorHex: true}}),
      db.label.findMany({where: {workspaceId, boardId: {in: ids}}, orderBy: {id: 'asc'}, take: ids.length * 100, select: {id: true, boardId: true, name: true, colorHex: true}}),
      db.customField.findMany({
        where: {workspaceId, boardId: {in: ids}},
        orderBy: [{position: 'asc'}, {id: 'asc'}],
        take: ids.length * 50,
        select: {id: true, boardId: true, name: true, type: true, options: {orderBy: {id: 'asc'}, take: 100, select: {id: true, name: true, colorHex: true}}},
      }),
      db.flow.findMany({where: {workspaceId, boardId: {in: ids}}, orderBy: {id: 'asc'}, take: ids.length * 100, select: {boardId: true, name: true, triggerKind: true, enabled: true, config: true}}),
    ]);
    const by = <T extends {boardId: number}>(rows: T[]) => {
      const m = new Map<number, T[]>();
      for (const r of rows) (m.get(r.boardId) ?? m.set(r.boardId, []).get(r.boardId)!).push(r);
      return m;
    };
    const [lanesBy, labelsBy, fieldsBy, flowsBy] = [by(lanes), by(labels), by(fields), by(flows)];
    for (const b of boards) {
      out.write(
        `${boardIds.length ? ',' : ''}${JSON.stringify({
          id: b.id,
          name: b.name,
          visibility: b.visibility,
          archived: b.archivedAt !== null,
          createdAt: b.createdAt.toISOString(),
          cardNumbers: b.cardNumbers,
          voting: b.voting,
          lists: (lanesBy.get(b.id) ?? []).map(l => ({id: l.id, name: l.name, archived: l.archivedAt !== null, wipLimit: l.wipLimit, color: l.colorHex})),
          labels: (labelsBy.get(b.id) ?? []).map(l => ({id: l.id, name: l.name, color: l.colorHex})),
          customFields: (fieldsBy.get(b.id) ?? []).map(f => ({id: f.id, name: f.name, type: f.type, options: f.options.map(o => ({id: o.id, name: o.name, color: o.colorHex}))})),
          flows: (flowsBy.get(b.id) ?? []).map(f => ({name: f.name, trigger: f.triggerKind, enabled: f.enabled, config: f.config})),
        })}`
      );
      boardIds.push(b.id);
      folders.add(b.id, b.name);
    }
    after = ids[ids.length - 1]!;
    if (boardIds.length >= EXPORT_RULES.maxBoards) {
      truncated = (await db.board.count({where: {workspaceId, inboxOf: null, id: {gt: after}}, take: 1})) > 0 || truncated;
      break;
    }
  }
  out.write('],"cards":[');

  // Cards: one keyset walk over the workspace's cards, only those of the exported boards.
  let cards = 0;
  let cursor = 0;
  if (boardIds.length) {
    for (;;) {
      if (cards >= maxCards) {
        // At the card cap: truncated only when a card is left.
        const more = await db.$queryRaw<{id: number}[]>`
          SELECT c.id FROM cards c WHERE c.workspace_id = ${workspaceId} AND c.id > ${cursor} AND c.board_id = ANY(${boardIds}::int[]) ORDER BY c.id LIMIT 1`;
        truncated = more.length > 0 || truncated;
        break;
      }
      if (now() - started > budget) {
        truncated = true;
        break;
      }
      const take = Math.min(CARD_BATCH, maxCards - cards);
      const rows = await db.$queryRaw<CardRow[]>`
        SELECT c.id, c.board_id, c.lane_id, c.number, c.title, c.description_md, c.priority, c.start_date, c.due_date,
               c.completed_at, c.archived_at, c.created_at, c.parent_card_id, c.vote_count,
               c.comment_count, c.checklist_total
        FROM cards c
        WHERE c.workspace_id = ${workspaceId} AND c.id > ${cursor} AND c.board_id = ANY(${boardIds}::int[])
        ORDER BY c.id
        LIMIT ${take}::int`;
      if (!rows.length) break;
      cursor = rows[rows.length - 1]!.id;
      let stop = false;
      for (const group of groupByWeight(rows)) {
        // The size of what comes is checked card by card, the time group by group.
        if (now() - started > budget) stop = true;
        if (stop) break;
        const kids = await children(db, workspaceId, group.map(r => r.id), boardIds);
        for (const r of group) {
          const text = JSON.stringify(cardJson(r, kids, folders));
          // Room for the closing brackets and counts.
          if (out.size() + text.length * 3 + 1024 > maxBytes) {
            stop = true;
            break;
          }
          out.write(`${cards ? ',' : ''}${text}`);
          cards++;
        }
      }
      if (stop) {
        truncated = true;
        break;
      }
      if (rows.length < take) break;
    }
  }
  out.write(`],"truncated":${truncated},"counts":${JSON.stringify({boards: boardIds.length, cards})}}`);
  out.flush();
  return {parts: out.parts, bytes: out.bytes, boards: boardIds.length, cards, truncated};
}

type Kids = Awaited<ReturnType<typeof children>>;

/** Everything one batch of cards needs, side by side in ONE round trip. Names only, never an email. */
async function children(db: PrismaClient, workspaceId: number, ids: number[], boardIds: number[]) {
  const list = Prisma.join(ids);
  const [cardLabels, members, checklists, comments, attachments, links, mirrors, values, picks, users] = await Promise.all([
    db.cardLabel.findMany({where: {cardId: {in: ids}}, select: {cardId: true, label: {select: {name: true}}}, orderBy: {labelId: 'asc'}, take: ids.length * 50}),
    db.cardMember.findMany({where: {workspaceId, cardId: {in: ids}}, select: {cardId: true, userId: true}, take: ids.length * 50}),
    db.checklist.findMany({
      where: {workspaceId, cardId: {in: ids}},
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      take: ids.length * 20,
      select: {cardId: true, title: true, items: {orderBy: [{position: 'asc'}, {id: 'asc'}], take: 100, select: {text: true, doneAt: true, assigneeId: true, dueDate: true}}},
    }),
    db.$queryRaw<{card_id: number; author_id: number | null; body_md: string; created_at: Date}[]>`
      SELECT card_id, author_id, body_md, created_at FROM (
        SELECT card_id, author_id, body_md, created_at, id, row_number() OVER (PARTITION BY card_id ORDER BY id) AS rn
        FROM comments WHERE workspace_id = ${workspaceId} AND card_id IN (${list})
      ) t WHERE rn <= ${COMMENTS_PER_CARD} ORDER BY card_id, id`,
    db.attachment.findMany({
      where: {workspaceId, cardId: {in: ids}, ready: true},
      orderBy: {id: 'asc'},
      take: ids.length * 50,
      select: {id: true, cardId: true, name: true, size: true, contentType: true, url: true, fileId: true},
    }),
    // Links whose other card is in the export (same workspace, an exported board).
    db.$queryRaw<{card_id: number; linked_card_id: number; kind: string}[]>`
      SELECT l.card_id, l.linked_card_id, l.kind FROM card_links l JOIN cards t ON t.id = l.linked_card_id
      WHERE l.workspace_id = ${workspaceId} AND l.card_id IN (${list}) AND t.workspace_id = ${workspaceId} AND t.board_id = ANY(${boardIds}::int[])
      LIMIT ${ids.length * 50}::int`,
    db.cardMirror.findMany({where: {workspaceId, cardId: {in: ids}, boardId: {in: boardIds}}, select: {cardId: true, boardId: true, laneId: true}, take: ids.length * 20}),
    db.cardFieldValue.findMany({
      where: {workspaceId, cardId: {in: ids}},
      select: {cardId: true, fieldId: true, textValue: true, numberValue: true, dateValue: true, boolValue: true, optionId: true, urlValue: true, personId: true},
      take: ids.length * 50,
    }),
    db.cardFieldOption.findMany({where: {workspaceId, cardId: {in: ids}}, select: {cardId: true, fieldId: true, optionId: true}, take: ids.length * 200}),
    db.$queryRaw<{id: number; name: string}[]>`
      SELECT u.id, u.name FROM users u
      WHERE u.id IN (
        SELECT user_id FROM card_members WHERE workspace_id = ${workspaceId} AND card_id IN (${list})
        UNION SELECT author_id FROM comments WHERE workspace_id = ${workspaceId} AND card_id IN (${list}) AND author_id IS NOT NULL
        UNION SELECT ci.assignee_id FROM checklist_items ci JOIN checklists cl ON cl.id = ci.checklist_id
              WHERE cl.workspace_id = ${workspaceId} AND cl.card_id IN (${list}) AND ci.assignee_id IS NOT NULL
        UNION SELECT person_id FROM card_field_values WHERE workspace_id = ${workspaceId} AND card_id IN (${list}) AND person_id IS NOT NULL
      )
      LIMIT ${ids.length * 300}::int`,
  ]);
  const group = <T extends {cardId: number}>(rows: T[]) => {
    const m = new Map<number, T[]>();
    for (const r of rows) (m.get(r.cardId) ?? m.set(r.cardId, []).get(r.cardId)!).push(r);
    return m;
  };
  return {
    names: new Map(users.map(u => [u.id, safeName(u.name)])),
    labels: group(cardLabels),
    members: group(members),
    checklists: group(checklists),
    comments: group(comments.map(c => ({...c, cardId: c.card_id}))),
    attachments: group(attachments.flatMap(a => (a.cardId === null ? [] : [{...a, cardId: a.cardId}]))),
    links: group(links.map(l => ({...l, cardId: l.card_id}))),
    mirrors: group(mirrors),
    values: group(values),
    picks: group(picks),
  };
}

function cardJson(r: CardRow, k: Kids, folders: BoardFolders) {
  const name = (id: number | null) => (id === null ? null : (k.names.get(id) ?? 'Member'));
  const picksBy = new Map<number, number[]>();
  for (const p of k.picks.get(r.id) ?? []) (picksBy.get(p.fieldId) ?? picksBy.set(p.fieldId, []).get(p.fieldId)!).push(p.optionId);
  const fields: {field: number; value: Record<string, unknown>}[] = (k.values.get(r.id) ?? []).map(v => ({
    field: v.fieldId,
    value:
      v.personId !== null ? {person: name(v.personId)}
      : v.optionId !== null ? {option: v.optionId}
      : v.urlValue !== null ? {url: v.urlValue}
      : v.dateValue !== null ? {date: day(v.dateValue)}
      : v.numberValue !== null ? {number: v.numberValue}
      : v.boolValue !== null ? {checked: v.boolValue}
      : {text: v.textValue ?? ''},
  }));
  for (const [field, options] of picksBy) fields.push({field, value: {options}});
  return {
    id: r.id,
    board: r.board_id,
    list: r.lane_id,
    number: r.number,
    title: r.title,
    description: r.description_md,
    priority: r.priority,
    startDate: day(r.start_date),
    dueDate: day(r.due_date),
    completed: r.completed_at !== null,
    archived: r.archived_at !== null,
    createdAt: r.created_at.toISOString(),
    parent: r.parent_card_id,
    labels: (k.labels.get(r.id) ?? []).map(l => l.label.name),
    assignees: (k.members.get(r.id) ?? []).map(m => name(m.userId)),
    votes: r.vote_count,
    links: (k.links.get(r.id) ?? []).map(l => ({kind: l.kind, card: l.linked_card_id})),
    mirrors: (k.mirrors.get(r.id) ?? []).map(m => ({board: m.boardId, list: m.laneId})),
    fields,
    checklists: (k.checklists.get(r.id) ?? []).map(cl => ({
      title: cl.title,
      items: cl.items.map(i => ({text: i.text, done: i.doneAt !== null, assignee: name(i.assigneeId), dueDate: day(i.dueDate)})),
    })),
    comments: (k.comments.get(r.id) ?? []).map(c => ({author: c.author_id === null ? null : name(c.author_id), createdAt: c.created_at.toISOString(), text: c.body_md})),
    // Metadata only: never the bytes, never a link to a stored file. A file names its attachment id and its place in
    // "Download with files" (item 20), where the browser puts the bytes it fetched through a checked, short link.
    attachments: attachmentsJson(k.attachments.get(r.id) ?? [], folders.get(r.board_id) ?? 'board', r),
  };
}

type AttachmentRow = {id: number; name: string; size: number; contentType: string; url: string | null; fileId: string | null};

/** A card's attachments in the export: a link keeps its address; a file gets `id` and `zipPath` (src/lib/zip-paths.ts). */
function attachmentsJson(rows: AttachmentRow[], boardFolder: string, card: CardRow) {
  const paths = cardFilePaths(boardFolder, {id: card.id, number: card.number, title: card.title}, rows.filter(a => a.fileId !== null).map(a => a.name));
  let i = 0;
  return rows.map(a =>
    a.fileId !== null
      ? {id: a.id, name: a.name, size: a.size, type: a.contentType, zipPath: paths[i++]!}
      : {name: a.name, size: a.size, type: a.contentType, ...(a.url ? {url: a.url} : {})}
  );
}

/* --------------------------------------------------------------------- job */

/** The files API's answers for "storage is not set up for this app". */
export const STORAGE_OFF: ReadonlySet<string> = new Set(['E_STORAGE_NEEDS_PACK', 'E_STORAGE_OFF', 'E_STORAGE_UNAVAILABLE']);

type Upload = (siteUrl: string, name: string, parts: Uint8Array[], size: number, keep: (fileId: string) => Promise<void>) => Promise<{ok: true; fileId: string} | {ok: false; retry: boolean; code: string}>;

/** Platform storage: a private file, the bytes PUT by this job (the server is the uploader here), then confirmed. */
const platformUpload: Upload = async (siteUrl, name, parts, size, keep) => {
  const grant = await createUpload(siteUrl, {name, contentType: 'application/json', size});
  if (!grant.ok) {
    if (STORAGE_OFF.has(grant.code)) return {ok: false, retry: false, code: 'storage_unavailable'};
    if (grant.code === 'E_STORAGE_LIMIT') return {ok: false, retry: false, code: 'storage_full'};
    return {ok: false, retry: grant.status === 0 || grant.status >= 500, code: 'storage_error'};
  }
  const fileId = grant.data.file.id;
  // Kept on the row BEFORE the bytes go: a run that dies after this leaves a file the cleanup can find.
  await keep(fileId);
  // The Blob holds its own copy: the parts are let go, so the file is in memory once while it is sent.
  const file = new Blob(parts as BlobPart[], {type: 'application/json'});
  parts.length = 0;
  let res: Response;
  try {
    res = await fetch(new URL(grant.data.upload.url, siteUrl), {
      method: 'PUT',
      headers: grant.data.upload.headers,
      body: file,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return {ok: false, retry: true, code: 'upload_failed'};
  }
  if (!res.ok) return {ok: false, retry: res.status >= 500, code: 'upload_failed'};
  const done = await completeUpload(siteUrl, fileId);
  if (!done.ok) return {ok: false, retry: done.status === 0 || done.status >= 500, code: 'upload_failed'};
  return {ok: true, fileId};
};

export type ExportJobDeps = {upload?: Upload; send?: Send; queueEmail?: (siteUrl: string, id: number) => Promise<unknown>; siteUrl?: string | null; build?: BuildOptions};

const queueEmailJob = (siteUrl: string, id: number) =>
  sendJob(siteUrl, WORKSPACE_EXPORT_LIST, {e: id} satisfies ExportPayload, {key: `workspace-export-email-${id}`, label: `Workspace export #${id} · email`});

/** The email: a link to Settings (the download needs the requester's session there). Names no other person. */
export function exportEmail(workspaceName: string, origin: string, keepDays: number) {
  const link = `${origin.replace(/\/+$/, '')}/app/settings/import-export`;
  const subject = 'Your Lanefold workspace export is ready';
  const lead = `The export of the workspace "${workspaceName}" is ready. Download it from Settings, Import and export, within ${keepDays} days.`;
  return {
    subject,
    text: `${lead}\n\n${link}\n\nYou asked for this export. If you did not, tell the workspace owner.`,
    html: `<p>${escapeHtml(lead)}</p><p><a href="${escapeHtml(link)}">Open Import and export</a></p><p>You asked for this export. If you did not, tell the workspace owner.</p>`,
  };
}

const fail = (db: PrismaClient, id: number, error: string) =>
  db.workspaceExport.updateMany({where: {id, status: {in: ['queued', 'running']}}, data: {status: 'failed', error, finishedAt: new Date()}});

/**
 * One export, then (as a second job of this list) its email. Safe to repeat: a `ready` row only gets the email it still
 * waits for (`email_problem` = pending), a `failed` one (or gone) is left alone; a `running` row is taken over (the run
 * before died). The requester must still be an owner or admin of the workspace, and the plan must still
 * have the feature. A failure that retrying cannot fix ends the row `failed` with a short code; the last try does too.
 */
export async function runWorkspaceExport(db: PrismaClient, data: unknown, job?: Pick<JobInfo, 'attempt' | 'maxAttempts'>, deps: ExportJobDeps = {}): Promise<void> {
  const id = typeof data === 'object' && data !== null ? (data as {e?: unknown}).e : undefined;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) throw new DontRetry('Bad payload.');
  const siteUrl = 'siteUrl' in deps ? deps.siteUrl : config.siteUrl;
  const claimed = await db.$queryRaw<{workspace_id: number; requested_by: number | null; file_id: string | null}[]>`
    UPDATE workspace_exports SET status = 'running', started_at = now(), updated_at = now()
    WHERE id = ${id} AND status IN ('queued', 'running')
    RETURNING workspace_id, requested_by, file_id`;
  const row = claimed[0];
  if (!row) return emailRequester(db, id, siteUrl ?? null, job, deps.send);
  const {workspace_id: workspaceId, requested_by: requester} = row;
  try {
    // Read the plan now, never a memo from earlier on this client (a job may share one for a long time).
    forgetEntitlements(db, workspaceId);
    const [member, ent] = await Promise.all([requester === null ? null : membership(db, workspaceId, requester), getEntitlements(db, workspaceId)]);
    if (!member || member.rank < 3) return void (await fail(db, id, 'forbidden'));
    if (!ent?.features.workspaceExport) return void (await fail(db, id, 'plan_feature'));
    if (!siteUrl) return void (await fail(db, id, 'storage_unavailable'));
    // A file of an earlier try that died half way: hand it to the file cleanup before making a new one.
    if (row.file_id) {
      await db.$executeRaw`INSERT INTO file_deletions (file_id) VALUES (${row.file_id}) ON CONFLICT (file_id) DO NOTHING`;
      await db.workspaceExport.updateMany({where: {id}, data: {fileId: null}});
    }
    const built = await buildWorkspaceExport(db, workspaceId, deps.build);
    const ws = await db.workspace.findUnique({where: {id: workspaceId}, select: {name: true, slug: true}});
    const name = `lanefold-${(ws?.slug ?? 'workspace').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'workspace'}-${new Date().toISOString().slice(0, 10)}.json`;
    const keep = async (fileId: string) => void (await db.workspaceExport.updateMany({where: {id}, data: {fileId}}));
    const up = await (deps.upload ?? platformUpload)(siteUrl, name, built.parts, built.bytes, keep);
    if (!up.ok) {
      if (up.retry && (!job || job.attempt < job.maxAttempts)) throw new Error(`Storage did not take the export (${up.code}); trying again.`);
      return void (await fail(db, id, up.code));
    }
    const expiresAt = new Date(Date.now() + EXPORT_RULES.keepDays * 86_400_000);
    await db.workspaceExport.updateMany({
      where: {id},
      data: {status: 'ready', fileId: up.fileId, sizeBytes: built.bytes, boards: built.boards, cards: built.cards, truncated: built.truncated, error: null, emailProblem: EMAIL_PENDING, finishedAt: new Date(), expiresAt},
    });
    // Its own run, with its own 60 seconds and retries. Not accepted: this job runs again and finds the email waiting.
    await (deps.queueEmail ?? queueEmailJob)(siteUrl, id);
  } catch (error) {
    if (error instanceof DontRetry || (job && isLastTry(job))) {
      await fail(db, id, 'failed');
      await settleEmail(db, id, 'try_later');
    }
    throw error;
  }
}

const isLastTry = (job?: Pick<JobInfo, 'attempt' | 'maxAttempts'>) => !job || job.attempt >= job.maxAttempts;

/** The email's end: null when it went, else why not (Settings then says to download the file there). */
const settleEmail = (db: PrismaClient, id: number, emailProblem: string | null) =>
  db.workspaceExport.updateMany({where: {id, status: 'ready', emailProblem: EMAIL_PENDING}, data: {emailProblem}});

/**
 * The email of a finished export that still waits for one, to the requester's OWN sign-in address only. Busy: thrown, so
 * the job tries again with the same key; anything else is settled on the row. It never fails the export.
 */
async function emailRequester(db: PrismaClient, id: number, origin: string | null, job?: Pick<JobInfo, 'attempt' | 'maxAttempts'>, send?: Send) {
  const row = await db.workspaceExport.findFirst({
    where: {id, status: 'ready', emailProblem: EMAIL_PENDING},
    select: {workspace: {select: {name: true}}, requester: {select: {email: true, status: true}}},
  });
  if (!row) return;
  if (!row.requester?.email || row.requester.status !== 'active') return void (await settleEmail(db, id, 'no_address'));
  if (!origin) return void (await settleEmail(db, id, 'not_set_up'));
  const sent = await deliver({to: row.requester.email, ...exportEmail(row.workspace.name, origin, EXPORT_RULES.keepDays), idempotencyKey: `workspace-export-${id}`, tag: 'workspace-export'}, send);
  const health = new EmailHealth();
  health.see(sent);
  await health.flush(db);
  if (sent.outcome === 'retry' && !isLastTry(job)) throw new Error('Email is busy; trying again later.');
  await settleEmail(db, id, sent.outcome === 'sent' ? null : (sent.problem ?? 'failed').slice(0, 32));
}

/** Hourly (old-data-cleanup): expired exports are deleted; the trigger hands each file to `file-cleanup`. Never throws. */
export async function sweepWorkspaceExports(db: PrismaClient, now = new Date()): Promise<number> {
  try {
    const stale = new Date(now.getTime() - EXPORT_RULES.staleMinutes * 60_000);
    // A failed or long-dead export is kept as long as a ready one (it still counts in the daily limit for a day).
    const keepFailed = new Date(now.getTime() - EXPORT_RULES.keepDays * 86_400_000);
    await db.workspaceExport.updateMany({where: {status: {in: ['queued', 'running']}, createdAt: {lt: stale}}, data: {status: 'failed', error: 'timeout', finishedAt: now}});
    const gone = await db.$executeRaw`
      DELETE FROM workspace_exports WHERE id IN (
        SELECT id FROM workspace_exports
        WHERE (expires_at IS NOT NULL AND expires_at < ${now}) OR (status = 'failed' AND created_at < ${keepFailed})
        LIMIT 500)`;
    return gone;
  } catch (err) {
    console.error(`[workspace-export] sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}
