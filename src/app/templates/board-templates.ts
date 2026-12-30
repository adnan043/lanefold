import {queryOptions} from '@tanstack/react-query';

import {call} from '../api';

/** Board templates (docs/product/features/board-templates.md): the client side of `src/server/routes/board-templates.ts`. */

export type BoardTemplateItem = {id: number; name: string; description: string; lists: number; cards: number; mine: boolean; createdAt: string};
export type BoardTemplateList = {items: BoardTemplateItem[]; max: number; canCreate: boolean; canManage: boolean};
export type BoardTemplatePreview = {description: string; lists: {name: string; cards: number}[]; cards: number; labels: number; fields: number; flows: number};

export const boardTemplatesQuery = (workspaceId: number) =>
  queryOptions({
    queryKey: ['board-templates', workspaceId],
    queryFn: () => call<BoardTemplateList>('GET', `/workspaces/${workspaceId}/board-templates`),
    staleTime: 60_000,
  });

export const boardTemplatePreviewQuery = (id: number) =>
  queryOptions({
    queryKey: ['board-template', id],
    queryFn: async () => (await call<{preview: BoardTemplatePreview}>('GET', `/board-templates/${id}`)).preview,
    staleTime: 5 * 60_000,
  });

/** One create attempt's key: kept across its retries (a lost answer never makes a second board), new for the next attempt. */
export const newAttemptKey = (): string => (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-key`).slice(0, 64);

export type FromTemplate = {name: string; key: string; cards: boolean} & ({templateId: number} | {builtin: string; listNames?: string[]});

/** Makes the board (one transaction on the server) and answers its id, and how many flows were left out. */
export async function createFromTemplate(workspaceId: number, body: FromTemplate): Promise<{id: number; skippedFlows: number}> {
  const res = await call<{board: {id: number}; skipped: {flows: number}}>('POST', `/workspaces/${workspaceId}/boards/from-template`, body);
  return {id: res.board.id, skippedFlows: res.skipped?.flows ?? 0};
}
