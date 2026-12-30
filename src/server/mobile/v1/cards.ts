import {Hono} from 'hono';

import {requireAuth, withDb, withViewer} from '../../../platform/guards';
import {archiveCard, boardFor, createCards, moveCard, refused as boardRefused} from '../../services/boards';
import {
  addChecklist,
  addChecklistItems,
  addComment,
  assign,
  cardCtx,
  cardDetail,
  cardLabel,
  completeAttachment,
  errAt,
  parseChecklistItemPatch,
  parseChecklistItems,
  parseDetails,
  parseNewComment,
  parseTitle,
  patchChecklistItem,
  patchDetails,
  refused,
  startAttachmentUpload,
  uploadInput,
  type CardDetailsPatch,
  type Parsed,
} from '../../services/card-detail';
import {moveCardToOtherBoard} from '../../services/card-move-board';
import type {SiteReq} from '../../services/request';
import {addSubCard, cardSubCards} from '../../services/sub-cards';
import {addCardLink, cardLinks} from '../../services/card-links';
import {
  boardLabels,
  boardLists,
  cardMembers,
  cardPeople,
  idOf,
  isNameRefusal,
  lastCardOf,
  LINK_KINDS,
  type LinkKind,
  type NameRef,
  parseSubCardBody,
  pickNamed,
  placeOf,
  seatableBoard,
  workspaceBoards,
  type Named,
} from '../../services/token-clients';
import {cardOut, type WebCard, type WebDetail, type WebLinks, type WebSubCards} from './shapes';
import {jsonBody, nameRef, nameRefs, partial, reading, refusal, served, site, writing, type V1Env} from './support';

/**
 * Reading and changing cards (docs/api-contract-mobile-v1.md). Every step is the website's own operation
 * (`src/server/services/`): the same access checks (a card or board the person can't see is a 404, a viewer's write a
 * 403), the same activity rows, realtime bumps, notifications, webhooks and Flows. Names the caller gives (a list, a
 * label, a person, a board) are resolved among what they may name; every name is resolved BEFORE the first write.
 */
const MAX_NAMED = 10;

type Changes = {
  fields: CardDetailsPatch | null;
  addLabels?: NameRef[];
  removeLabels?: NameRef[];
  addMembers?: NameRef[];
  removeMembers?: NameRef[];
};

/** The card's own fields as the website's card panel takes them (`parseDetails`: the same rules and words). */
function detailsOf(v: Record<string, unknown>, withTitle: boolean): Parsed<CardDetailsPatch | null> {
  const raw: Record<string, unknown> = {};
  if (withTitle && v.title !== undefined) raw.title = v.title;
  if (v.description !== undefined) raw.descriptionMd = v.description;
  if (v.dueDate !== undefined) raw.dueDate = v.dueDate;
  if (v.priority !== undefined) raw.priority = v.priority;
  if (v.done !== undefined) raw.completed = v.done;
  if (!Object.keys(raw).length) return {ok: true, value: null};
  const parsed = parseDetails(raw);
  if (parsed.ok) return parsed;
  // The website names the description `descriptionMd` and done `completed`; v1 answers with its own field names.
  const rename: Record<string, string> = {descriptionMd: 'description', completed: 'done'};
  return {ok: false, errors: Object.fromEntries(Object.entries(parsed.errors).map(([k, e]) => [rename[k] ?? k, e]))};
}

function namesOf(v: Record<string, unknown>, keys: readonly (keyof Omit<Changes, 'fields'>)[]): Parsed<Omit<Changes, 'fields'>> {
  const out: Omit<Changes, 'fields'> = {};
  for (const key of keys) {
    const r = nameRefs(v[key], MAX_NAMED);
    if (!r.ok) return errAt(key, {code: 'invalid', message: `Give up to ${MAX_NAMED} names or ids.`});
    if (r.value?.length) out[key] = r.value;
  }
  return {ok: true, value: out};
}

const newCardBody = jsonBody(v => {
  const list = nameRef(v.list);
  if (!list.ok) return errAt('list', {code: 'required', message: 'Name the list (or give its id).'});
  const title = parseDetails({title: v.title});
  if (!title.ok) return title.errors.title ? errAt('title', title.errors.title) : title;
  const fields = detailsOf({...v, title: undefined, done: undefined}, false);
  if (!fields.ok) return fields;
  const names = namesOf({addLabels: v.labels, addMembers: v.members}, ['addLabels', 'addMembers']);
  if (!names.ok) return {ok: false, errors: Object.fromEntries(Object.entries(names.errors).map(([k, e]) => [k === 'addLabels' ? 'labels' : 'members', e]))};
  return {ok: true, value: {list: list.value, title: title.value.title!, changes: {fields: fields.value, ...names.value} as Changes}};
});

const cardPatchBody = jsonBody(v => {
  const fields = detailsOf(v, true);
  if (!fields.ok) return fields;
  const names = namesOf(v, ['addLabels', 'removeLabels', 'addMembers', 'removeMembers']);
  if (!names.ok) return names;
  if (!fields.value && !Object.keys(names.value).length) return errAt('title', {code: 'required', message: 'Nothing to change.'});
  return {ok: true, value: {fields: fields.value, ...names.value} as Changes};
});

const moveBody = jsonBody(v => {
  const list = nameRef(v.list);
  if (!list.ok) return errAt('list', {code: 'required', message: 'Name the list (or give its id).'});
  let board: NameRef | null = null;
  if (v.board !== undefined && v.board !== null) {
    const b = nameRef(v.board);
    if (!b.ok) return errAt('board', {code: 'invalid', message: 'Name the board (or give its id).'});
    board = b.value;
  }
  const position = v.position === undefined ? 'bottom' : v.position;
  if (position !== 'top' && position !== 'bottom') return errAt('position', {code: 'invalid', message: 'Use top or bottom.'});
  let afterCardId: number | null = null;
  if (v.afterCardId !== undefined && v.afterCardId !== null) {
    const id = v.afterCardId;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) return errAt('afterCardId', {code: 'invalid', message: 'Unknown card.'});
    afterCardId = id;
  }
  return {ok: true, value: {list: list.value, board, position: position as 'top' | 'bottom', afterCardId}};
});

const doneBody = jsonBody(v => (typeof v.done === 'boolean' ? {ok: true, value: {done: v.done}} : errAt('done', {code: 'invalid', message: 'Use true or false.'})));

const commentBody = jsonBody(v => {
  const parsed = parseNewComment({body: v.text, clientId: v.clientId});
  if (parsed.ok) return parsed;
  return {ok: false, errors: Object.fromEntries(Object.entries(parsed.errors).map(([k, e]) => [k === 'body' ? 'text' : k, e]))};
});

const checklistBody = jsonBody(v => {
  const title = parseTitle({title: v.title});
  if (!title.ok) return title;
  if (v.items === undefined || (Array.isArray(v.items) && v.items.length === 0)) return {ok: true, value: {title: title.value.title, texts: [] as string[]}};
  const items = parseChecklistItems({texts: v.items});
  if (!items.ok) return {ok: false, errors: Object.fromEntries(Object.entries(items.errors).map(([k, e]) => [k === 'text' ? 'items' : k, e]))};
  return {ok: true, value: {title: title.value.title, texts: items.value.texts}};
});

const itemBody = jsonBody(v => {
  const raw: Record<string, unknown> = {};
  if (v.done !== undefined) raw.done = v.done;
  if (v.text !== undefined) raw.text = v.text;
  return parseChecklistItemPatch(raw);
});

const uploadBody = jsonBody(uploadInput);
const subCardBody = jsonBody(parseSubCardBody);
const linkBody = jsonBody(v => {
  const id = v.cardId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > 2_147_483_647) return errAt('cardId', {code: 'required', message: 'Choose a card.'});
  const kind = v.kind === undefined ? 'relates' : v.kind;
  if (typeof kind !== 'string' || !(LINK_KINDS as readonly string[]).includes(kind)) return errAt('kind', {code: 'invalid', message: `Use one of: ${LINK_KINDS.join(', ')}.`});
  return {ok: true, value: {cardId: id, kind: kind as LinkKind}};
});

/** Picks every ref among `options`, or the first refusal. */
function pickAll(field: string, what: string, refs: NameRef[] | undefined, options: Named[]) {
  const ids: number[] = [];
  for (const ref of refs ?? []) {
    const hit = pickNamed(field, what, ref, options);
    if (isNameRefusal(hit)) return hit;
    ids.push(hit.id);
  }
  return ids;
}

type Resolved = {fields: CardDetailsPatch | null; addLabels: number[]; removeLabels: number[]; addMembers: number[]; removeMembers: number[]};

/**
 * Applies resolved changes to a card, step by step, each step the website's own write (its own transaction, activity
 * row and after-answer work, as each click in the card panel). The first refusal ends it (`null` = all applied).
 */
async function apply(c: SiteReq, cardId: number, r: Resolved): Promise<Response | null> {
  if (r.fields) {
    const res = await patchDetails(c, cardId, r.fields);
    if (res.status >= 300) return res;
  }
  for (const id of r.addLabels) {
    const res = await cardLabel(c, cardId, id, true);
    if (res.status >= 300) return res;
  }
  for (const id of r.removeLabels) {
    const res = await cardLabel(c, cardId, id, false);
    if (res.status >= 300) return res;
  }
  for (const id of r.addMembers) {
    const res = await assign(c, cardId, id, true);
    if (res.status >= 300) return res;
  }
  for (const id of r.removeMembers) {
    const res = await assign(c, cardId, id, false);
    if (res.status >= 300) return res;
  }
  return null;
}

export const cards = new Hono<V1Env>()
  .get('/cards/:id', withViewer, requireAuth, withDb, reading, async c => {
    const id = idOf(c.req.param('id'));
    const ctx = await cardCtx(c.var.db, c.var.viewer.id!, id, 'read');
    if (refused(ctx)) return refusal(c, ctx);
    // The panel's own reads, side by side (each checks access again, as the website's panel calls do).
    const [detail, subs, links, place] = await Promise.all([
      served<WebDetail>(cardDetail(site(c), id)),
      served<WebSubCards>(cardSubCards(site(c), id)),
      served<WebLinks>(cardLinks(site(c), id)),
      placeOf(c.var.db, ctx),
    ]);
    if (!detail.ok) return detail.res;
    if (!subs.ok) return subs.res;
    if (!links.ok) return links.res;
    return c.json({card: cardOut(detail.body, place, {subs: subs.body, links: links.body})});
  })

  .post('/boards/:id/cards', withViewer, requireAuth, withDb, writing, newCardBody, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const input = c.req.valid('json');
    const board = await boardFor(db, userId, idOf(c.req.param('id')), 'write');
    if (boardRefused(board)) return refusal(c, board);
    const scope = {workspaceId: board.access.workspaceId, boardId: board.boardId};
    const {changes} = input;
    const [lists, labels, people] = await Promise.all([
      boardLists(db, scope),
      changes.addLabels ? boardLabels(db, scope) : Promise.resolve([]),
      changes.addMembers ? cardPeople(db, seatableBoard(userId, board.boardId, board.access)) : Promise.resolve([]),
    ]);
    const list = pickNamed('list', 'list', input.list, lists);
    if (isNameRefusal(list)) return refusal(c, list);
    const addLabels = pickAll('labels', 'label', changes.addLabels, labels);
    if (!Array.isArray(addLabels)) return refusal(c, addLabels);
    const addMembers = pickAll('members', 'person', changes.addMembers, people);
    if (!Array.isArray(addMembers)) return refusal(c, addMembers);
    const made = await served<{items: WebCard[]}>(createCards(site(c), list.id, {titles: [input.title]}));
    if (!made.ok) return made.res;
    const cardId = made.body.items[0]!.id;
    const failed = await apply(site(c), cardId, {fields: changes.fields, addLabels, removeLabels: [], addMembers, removeMembers: []});
    if (failed) return partial(c, failed, cardId);
    return cardAnswer(site(c), cardId, 201);
  })

  .patch('/cards/:id', withViewer, requireAuth, withDb, writing, cardPatchBody, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const changes = c.req.valid('json');
    const ctx = await cardCtx(db, c.var.viewer.id!, id, 'write');
    if (refused(ctx)) return refusal(c, ctx);
    const wantsLabels = Boolean(changes.addLabels || changes.removeLabels);
    const [labels, people, members] = await Promise.all([
      wantsLabels ? boardLabels(db, ctx) : Promise.resolve([]),
      changes.addMembers ? cardPeople(db, ctx) : Promise.resolve([]),
      changes.removeMembers ? cardMembers(db, ctx) : Promise.resolve([]),
    ]);
    const addLabels = pickAll('addLabels', 'label', changes.addLabels, labels);
    if (!Array.isArray(addLabels)) return refusal(c, addLabels);
    const removeLabels = pickAll('removeLabels', 'label', changes.removeLabels, labels);
    if (!Array.isArray(removeLabels)) return refusal(c, removeLabels);
    const addMembers = pickAll('addMembers', 'person', changes.addMembers, people);
    if (!Array.isArray(addMembers)) return refusal(c, addMembers);
    const removeMembers = pickAll('removeMembers', 'assignee', changes.removeMembers, members);
    if (!Array.isArray(removeMembers)) return refusal(c, removeMembers);
    const failed = await apply(site(c), ctx.cardId, {fields: changes.fields, addLabels, removeLabels, addMembers, removeMembers});
    if (failed) return changes.fields || addLabels.length + removeLabels.length + addMembers.length + removeMembers.length > 1 ? partial(c, failed, ctx.cardId) : failed;
    return cardAnswer(site(c), ctx.cardId, 200);
  })

  .post('/cards/:id/move', withViewer, requireAuth, withDb, writing, moveBody, async c => {
    const db = c.var.db;
    const userId = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const input = c.req.valid('json');
    const ctx = await cardCtx(db, userId, id, 'write');
    if (refused(ctx)) return refusal(c, ctx);
    // The target board: the card's own unless another is named (among the workspace's boards this person can see).
    let target = {boardId: ctx.boardId, name: ctx.access.name, workspaceId: ctx.workspaceId};
    if (input.board !== null) {
      let boardId: number;
      if (typeof input.board === 'number') boardId = input.board;
      else {
        const hit = pickNamed('board', 'board', input.board, await workspaceBoards(db, userId, ctx.workspaceId));
        if (isNameRefusal(hit)) return refusal(c, hit);
        boardId = hit.id;
      }
      if (boardId !== ctx.boardId) {
        const other = await boardFor(db, userId, boardId, 'write');
        if (boardRefused(other) || other.access.workspaceId !== ctx.workspaceId) return c.json({error: 'not_found', message: 'No such board.'}, 404);
        target = {boardId, name: other.access.name, workspaceId: ctx.workspaceId};
      }
    }
    const list = pickNamed('list', 'list', input.list, await boardLists(db, target));
    if (isNameRefusal(list)) return refusal(c, list);
    const place = {card: {id: ctx.cardId, board: {id: target.boardId, name: target.name}, list: {id: list.id, name: list.name}}};
    if (target.boardId === ctx.boardId) {
      const afterId = input.afterCardId ?? (input.position === 'top' ? null : await lastCardOf(db, ctx, list.id, ctx.cardId));
      const moved = await served(moveCard(site(c), ctx.cardId, {laneId: list.id, afterId}));
      if (!moved.ok) return moved.res;
      return c.json(place);
    }
    // Another board: the end of its list (or right after a card), then to the top when asked (two moves, both recorded).
    const moved = await served(moveCardToOtherBoard(site(c), ctx.cardId, {boardId: target.boardId, laneId: list.id, afterId: input.afterCardId}));
    if (!moved.ok) return moved.res;
    if (input.position === 'top' && input.afterCardId === null) {
      const top = await served(moveCard(site(c), ctx.cardId, {laneId: list.id, afterId: null}));
      if (!top.ok) return partial(c, top.res, ctx.cardId);
    }
    return c.json(place);
  })

  .post('/cards/:id/done', withViewer, requireAuth, withDb, writing, doneBody, async c => {
    const {done} = c.req.valid('json');
    const out = await served<{card: WebCard}>(patchDetails(site(c), idOf(c.req.param('id')), {completed: done}));
    if (!out.ok) return out.res;
    return c.json({card: {id: out.body.card.id, title: out.body.card.title, done: out.body.card.completed}});
  })

  .post('/cards/:id/archive', withViewer, requireAuth, withDb, writing, async c => {
    const id = idOf(c.req.param('id'));
    const out = await served(archiveCard(site(c), id, true));
    if (!out.ok) return out.res;
    return c.json({card: {id, archived: true}});
  })

  .post('/cards/:id/comments', withViewer, requireAuth, withDb, writing, commentBody, async c => {
    const input = c.req.valid('json');
    const out = await served<{comment: {id: number; authorName: string | null; body: string; createdAt: string}; repeated?: boolean}>(
      addComment(site(c), idOf(c.req.param('id')), {body: input.body, mentions: [], clientId: input.clientId})
    );
    if (!out.ok) return out.res;
    const {comment} = out.body;
    return c.json({comment: {id: comment.id, author: comment.authorName, text: comment.body, createdAt: comment.createdAt}, ...(out.body.repeated ? {repeated: true} : {})}, out.status as 200 | 201);
  })

  .post('/cards/:id/checklists', withViewer, requireAuth, withDb, writing, checklistBody, async c => {
    const id = idOf(c.req.param('id'));
    const {title, texts} = c.req.valid('json');
    const made = await served<{checklist: {id: number; title: string}}>(addChecklist(site(c), id, {title}));
    if (!made.ok) return made.res;
    const checklist = made.body.checklist;
    if (!texts.length) return c.json({checklist: {id: checklist.id, title: checklist.title, items: []}}, 201);
    const items = await served<{items: {id: number; text: string; done: boolean}[]}>(addChecklistItems(site(c), checklist.id, {texts}));
    if (!items.ok) return partial(c, items.res, id!);
    return c.json({checklist: {id: checklist.id, title: checklist.title, items: items.body.items.map(i => ({id: i.id, text: i.text, done: i.done}))}}, 201);
  })

  .patch('/checklist-items/:id', withViewer, requireAuth, withDb, writing, itemBody, async c => {
    const itemId = idOf(c.req.param('id'));
    const input = c.req.valid('json');
    const out = await served<{card: WebCard}>(patchChecklistItem(site(c), itemId, input));
    if (!out.ok) return out.res;
    const {card} = out.body;
    return c.json({item: {id: itemId, ...(input.done === undefined ? {} : {done: input.done}), ...(input.text === undefined ? {} : {text: input.text})}, card: {id: card.id, checklist: {done: card.checklistDone, total: card.checklistTotal}}});
  })

  .post('/cards/:id/attachments', withViewer, requireAuth, withDb, writing, uploadBody, async c => {
    const out = await served<{attachmentId: number; upload: {url: string; headers?: Record<string, string>; expiresAt?: string}}>(startAttachmentUpload(site(c), idOf(c.req.param('id')), c.req.valid('json')));
    if (!out.ok) return out.res;
    const {attachmentId, upload} = out.body;
    // Step 2 is the client's: PUT the bytes to `upload.url` with exactly `upload.headers` (straight to the storage), then complete.
    return c.json({attachmentId, upload: {method: 'PUT', url: upload.url, headers: upload.headers ?? {}, expiresAt: upload.expiresAt ?? null}}, 201);
  })

  .post('/attachments/:id/complete', withViewer, requireAuth, withDb, writing, async c => {
    const out = await served<{attachment?: {id: number; name: string; contentType: string; size: number}; ok?: boolean}>(completeAttachment(site(c), idOf(c.req.param('id'))));
    if (!out.ok) return out.res;
    const a = out.body.attachment;
    return c.json(a ? {attachment: {id: a.id, name: a.name, contentType: a.contentType, size: a.size}} : {ok: true});
  })

  .post('/cards/:id/sub-cards', withViewer, requireAuth, withDb, writing, subCardBody, async c => {
    const out = await served<{subCard: {id: number; number: number | null; title: string; laneName: string; completed: boolean}}>(addSubCard(site(c), idOf(c.req.param('id')), c.req.valid('json')));
    if (!out.ok) return out.res;
    const s = out.body.subCard;
    return c.json({subCard: {id: s.id, number: s.number, title: s.title, list: s.laneName, done: s.completed}}, 201);
  })

  .post('/cards/:id/links', withViewer, requireAuth, withDb, writing, linkBody, async c => {
    const out = await served<{link: WebLinks['links'][number] | null}>(addCardLink(site(c), idOf(c.req.param('id')), c.req.valid('json')));
    if (!out.ok) return out.res;
    const l = out.body.link;
    return c.json({link: l ? {id: l.id, kind: l.kind, card: l.card ? {id: l.card.id, number: l.card.number, title: l.card.title, board: l.card.boardName, list: l.card.laneName} : null} : null}, 201);
  });

/** After a write: the card as `get_card` shows it, without its sub-cards and links (one more read, the website's). */
async function cardAnswer(c: SiteReq, cardId: number, status: 200 | 201) {
  const ctx = await cardCtx(c.var.db, c.var.viewer.id!, cardId, 'read');
  if (refused(ctx)) return refusal(c, ctx);
  const [detail, place] = await Promise.all([served<WebDetail>(cardDetail(c, cardId)), placeOf(c.var.db, ctx)]);
  if (!detail.ok) return detail.res;
  return c.json({card: cardOut(detail.body, place)}, status);
}
