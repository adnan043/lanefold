import {randomBytes} from 'node:crypto';

import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import type {CallToolResult} from '@modelcontextprotocol/sdk/types.js';
import {z} from 'zod';

import {ApiError, type LanefoldClient, SignedOut} from './client.js';
import {readUploadable} from './files.js';

/**
 * The Lanefold tools. Each one is one or a few calls to the site's token clients' API, as the signed-in person: the
 * site decides access (what they can see and change), resolves names to ids and refuses with its own words. Answers are
 * compact JSON with ids and names (never an email).
 */
const id = z.number().int().positive().max(2_147_483_647);
const ref = z.union([id, z.string().trim().min(1).max(200)]);
const refs = z.array(ref).max(10);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'A date like 2027-01-31');
const priority = z.enum(['none', 'low', 'medium', 'high', 'urgent']);

const READ = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false} as const;
const WRITE = {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false} as const;

const text = (data: unknown): CallToolResult => ({content: [{type: 'text', text: JSON.stringify(data, null, 1)}]});

/** A refusal the AI can act on: the site's words, the field, and the choices for a name it could not match. */
function failure(error: unknown): CallToolResult {
  if (error instanceof SignedOut) return {isError: true, content: [{type: 'text', text: error.message}]};
  if (error instanceof ApiError) {
    const {fields, choices, partial} = error.body as {fields?: Record<string, string>; choices?: {id: number; name: string}[]; partial?: {cardId: number}};
    const lines = [`${error.message} (${error.status} ${error.code})`];
    if (fields) for (const [field, words] of Object.entries(fields)) if (words !== error.message) lines.push(`${field}: ${words}`);
    if (choices?.length) lines.push(`Choices: ${choices.map(c => `${c.name} (id ${c.id})`).join(', ')}`);
    if (partial) lines.push(`Card ${partial.cardId} was already made or changed before this step; read it with get_card before trying again.`);
    if (error.status === 429) lines.push('Wait a minute before the next call.');
    return {isError: true, content: [{type: 'text', text: lines.join('\n')}]};
  }
  return {isError: true, content: [{type: 'text', text: error instanceof Error ? error.message : 'Something went wrong.'}]};
}

const run = (work: () => Promise<unknown>) => work().then(text, failure);
const query = (params: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

export function registerTools(server: McpServer, client: LanefoldClient, env: NodeJS.ProcessEnv = process.env): void {
  /* ------------------------------------------------------------------ reads */
  server.registerTool(
    'list_workspaces',
    {title: 'List workspaces', description: 'The Lanefold workspaces you belong to, with your role in each. Start here to find a workspace id.', inputSchema: {}, annotations: READ},
    () => run(() => client.call('GET', '/workspaces'))
  );

  server.registerTool(
    'list_boards',
    {
      title: 'List boards',
      description: 'The boards of a workspace that you can see, newest first (30 a page). Pass `after` from the last answer\'s `next` for the next page.',
      inputSchema: {workspaceId: id, after: z.string().max(200).optional(), limit: z.number().int().min(1).max(30).optional()},
      annotations: READ,
    },
    ({workspaceId, after, limit}) => run(() => client.call('GET', `/workspaces/${workspaceId}/boards${query({after, limit})}`))
  );

  server.registerTool(
    'get_board',
    {
      title: 'Get a board',
      description:
        'A board\'s open lists, each with its first 15 card summaries (title, due date, priority, done, labels, members, checklist progress). ' +
        'For more cards of one list pass `listId` (and `after` from that list\'s `next`).',
      inputSchema: {boardId: id, listId: id.optional(), after: z.string().max(200).optional()},
      annotations: READ,
    },
    ({boardId, listId, after}) => run(() => (listId ? client.call('GET', `/lists/${listId}/cards${query({after})}`) : client.call('GET', `/boards/${boardId}`)))
  );

  server.registerTool(
    'search_cards',
    {
      title: 'Search cards',
      description:
        'Search the cards of a workspace: words, "exact phrases", -excluded words and operators: board:<name> list:<name> label:<name> ' +
        'member:<name or me> due:<overdue|today|week|none> is:<open|done|archived> has:<attachments|checklist|description>, or #42 for a card number. ' +
        '20 a page (`after` = the last answer\'s `next`); `order` updated (default) or due.',
      inputSchema: {workspaceId: id, query: z.string().min(1).max(1000), order: z.enum(['updated', 'due']).optional(), after: z.string().max(200).optional()},
      annotations: READ,
    },
    ({workspaceId, query: q, order, after}) => run(() => client.call('GET', `/workspaces/${workspaceId}/search${query({q, order, after})}`))
  );

  server.registerTool(
    'get_card',
    {
      title: 'Get a card',
      description: 'Everything on a card: description, list and board, labels, members, due date, priority, done, checklists with items, the newest comments, attachments, sub-cards and linked cards.',
      inputSchema: {cardId: id},
      annotations: READ,
    },
    ({cardId}) => run(() => client.call('GET', `/cards/${cardId}`))
  );

  /* ----------------------------------------------------------------- writes */
  server.registerTool(
    'create_card',
    {
      title: 'Create a card',
      description:
        'Add a card at the bottom of a list. `list`, `labels` and `members` take names (case does not matter) or ids; ' +
        'a name that matches nothing or several answers with the choices. Labels and members must exist on that board.',
      inputSchema: {
        boardId: id,
        list: ref,
        title: z.string().trim().min(1).max(200),
        description: z.string().max(20000).optional(),
        dueDate: day.nullable().optional(),
        priority: priority.optional(),
        labels: refs.optional(),
        members: refs.optional(),
      },
      annotations: WRITE,
    },
    ({boardId, ...body}) => run(() => client.call('POST', `/boards/${boardId}/cards`, body))
  );

  server.registerTool(
    'update_card',
    {
      title: 'Update a card',
      description:
        'Change a card: title, description (Markdown), due date (YYYY-MM-DD, or null to clear), priority, and labels or members to add or take off ' +
        '(by name or id). Only what you pass changes.',
      inputSchema: {
        cardId: id,
        title: z.string().trim().min(1).max(200).optional(),
        description: z.string().max(20000).optional(),
        dueDate: day.nullable().optional(),
        priority: priority.optional(),
        addLabels: refs.optional(),
        removeLabels: refs.optional(),
        addMembers: refs.optional(),
        removeMembers: refs.optional(),
      },
      annotations: WRITE,
    },
    ({cardId, ...body}) => run(() => client.call('PATCH', `/cards/${cardId}`, body))
  );

  server.registerTool(
    'move_card',
    {
      title: 'Move a card',
      description:
        'Move a card to a list (name or id), at the top, the bottom (default) or right after another card (`afterCardId`). ' +
        'Pass `board` (name or id) to move it to another board of the same workspace; its labels follow by name.',
      inputSchema: {cardId: id, list: ref, board: ref.optional(), position: z.enum(['top', 'bottom']).optional(), afterCardId: id.optional()},
      annotations: WRITE,
    },
    ({cardId, ...body}) => run(() => client.call('POST', `/cards/${cardId}/move`, body))
  );

  server.registerTool(
    'set_card_done',
    {title: 'Mark a card done', description: 'Mark a card done (true) or not done (false).', inputSchema: {cardId: id, done: z.boolean()}, annotations: {...WRITE, idempotentHint: true}},
    ({cardId, done}) => run(() => client.call('POST', `/cards/${cardId}/done`, {done}))
  );

  server.registerTool(
    'archive_card',
    {
      title: 'Archive a card',
      description: 'Archive a card: it leaves its board (people can still restore it in Lanefold). Ask before archiving.',
      inputSchema: {cardId: id},
      annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
    },
    ({cardId}) => run(() => client.call('POST', `/cards/${cardId}/archive`))
  );

  server.registerTool(
    'add_comment',
    {title: 'Comment on a card', description: 'Add a comment (Markdown, up to 5000 characters) to a card, as you.', inputSchema: {cardId: id, text: z.string().trim().min(1).max(5000)}, annotations: WRITE},
    // One key per call: a retried send is stored once by the site.
    ({cardId, text: body}) => run(() => client.call('POST', `/cards/${cardId}/comments`, {text: body, clientId: `mcp-${randomBytes(12).toString('hex')}`}))
  );

  server.registerTool(
    'add_checklist',
    {
      title: 'Add a checklist',
      description: 'Add a checklist to a card, with up to 20 items.',
      inputSchema: {cardId: id, title: z.string().trim().min(1).max(100), items: z.array(z.string().trim().min(1).max(300)).max(20).optional()},
      annotations: WRITE,
    },
    ({cardId, ...body}) => run(() => client.call('POST', `/cards/${cardId}/checklists`, body))
  );

  server.registerTool(
    'set_checklist_item',
    {
      title: 'Tick a checklist item',
      description: 'Tick (done: true) or untick a checklist item, or change its text. Item ids are in get_card.',
      inputSchema: {itemId: id, done: z.boolean().optional(), text: z.string().trim().min(1).max(300).optional()},
      annotations: WRITE,
    },
    ({itemId, ...body}) => run(() => client.call('PATCH', `/checklist-items/${itemId}`, body))
  );

  server.registerTool(
    'attach_file',
    {
      title: 'Attach a file',
      description:
        'Attach a file from this computer to a card (full path; images, PDF, text, CSV, JSON, ZIP, audio, video, Office files; ' +
        'up to the workspace plan\'s file size). Hidden files are never sent.',
      inputSchema: {cardId: id, path: z.string().min(1).max(4096), name: z.string().trim().min(1).max(200).optional()},
      annotations: WRITE,
    },
    ({cardId, path, name}) =>
      run(async () => {
        const file = await readUploadable(path, env, name);
        const grant = await client.call<{attachmentId: number; upload: {url: string; headers: Record<string, string>}}>('POST', `/cards/${cardId}/attachments`, {
          name: file.name,
          contentType: file.contentType,
          size: file.size,
        });
        await client.upload(grant.upload, file.bytes);
        return client.call('POST', `/attachments/${grant.attachmentId}/complete`);
      })
  );

  server.registerTool(
    'add_sub_card',
    {
      title: 'Add a sub-card',
      description: 'Make a new card (title) at the bottom of this card\'s list as its sub-card, or make an existing card of the same board (cardId) its sub-card.',
      inputSchema: {cardId: id, title: z.string().trim().min(1).max(200).optional(), subCardId: id.optional()},
      annotations: WRITE,
    },
    ({cardId, title, subCardId}) =>
      run(async () => {
        if ((title === undefined) === (subCardId === undefined)) throw new Error('Give either a title for a new sub-card or the subCardId of an existing card.');
        return client.call('POST', `/cards/${cardId}/sub-cards`, title === undefined ? {cardId: subCardId} : {title});
      })
  );

  server.registerTool(
    'link_cards',
    {
      title: 'Link two cards',
      description: 'Link a card to another card of the same workspace: relates (default), duplicates, or duplicated_by.',
      inputSchema: {cardId: id, otherCardId: id, kind: z.enum(['relates', 'duplicates', 'duplicated_by']).optional()},
      annotations: WRITE,
    },
    ({cardId, otherCardId, kind}) => run(() => client.call('POST', `/cards/${cardId}/links`, {cardId: otherCardId, kind}))
  );
}
