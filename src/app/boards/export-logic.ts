import {ApiError} from '../api';
import {codeForStatus, parseRetryAfter} from '../resilience';

/**
 * Board export, assembled in the browser from the paged API (DATA-6, `src/server/routes/import-export.ts`):
 *   GET /site-api/boards/:id/export.{json,csv}?cursor=start, then the `next` cursor until there is none.
 *   - json pages: `{format: 'lanefold.board.page.v1', exportedAt, board, labels, lanes, cards: [{lane, ...card}], next}`;
 *     the file is the one-answer shape: `{format: 'lanefold.board.v1', exportedAt, board, labels,
 *     lanes: [{name, archived, wipLimit, cards}], truncated: false, cardCount}` (it imports again as it is).
 *   - csv pages: the rows (header on page 1 only), the next cursor in the `x-export-next` header; the file is the pages
 *     joined in order, with the UTF-8 BOM in front (`Response.text()` drops it; spreadsheets need it for non-ASCII).
 * Pure apart from the `get` it is given, so tests feed it fake pages.
 */

export type ExportFormat = 'json' | 'csv';
export type JsonLane = {name: string; archived: boolean; wipLimit: number | null};
export type JsonPage = {
  format: 'lanefold.board.page.v1';
  exportedAt: string;
  board: Record<string, unknown>;
  labels: unknown[];
  lanes: JsonLane[];
  cards: ({lane: number} & Record<string, unknown>)[];
  next: string | null;
};
export type BoardFile = {
  format: 'lanefold.board.v1';
  exportedAt: string;
  board: Record<string, unknown>;
  labels: unknown[];
  lanes: (JsonLane & {cards: Record<string, unknown>[]})[];
  truncated: false;
  cardCount: number;
};

/** A 10,000-card board is ten pages; this bound only stops a server that never ends. */
export const MAX_EXPORT_PAGES = 200;
const BOM = '﻿';

/** The pages, in order, as the one-answer JSON file: each card goes to its lane (`lane` is an index into `lanes`). */
export function assembleJson(pages: JsonPage[]): BoardFile {
  const first = pages[0];
  if (!first) throw new Error('No export pages.');
  const lanes = first.lanes.map(lane => ({name: lane.name, archived: lane.archived, wipLimit: lane.wipLimit, cards: [] as Record<string, unknown>[]}));
  let cardCount = 0;
  for (const page of pages) {
    for (const {lane, ...card} of page.cards) {
      const target = lanes[lane];
      if (!target) throw new Error('The export changed while it was running. Start it again.');
      target.cards.push(card);
      cardCount++;
    }
  }
  return {format: 'lanefold.board.v1', exportedAt: first.exportedAt, board: first.board, labels: first.labels, lanes, truncated: false, cardCount};
}

/** CSV pages joined in order, with exactly one BOM in front. */
export const joinCsv = (pages: string[]): string => BOM + pages.map(page => (page.startsWith(BOM) ? page.slice(1) : page)).join('');

/** Records in CSV text (RFC 4180: a line break inside quotes is not a new row). */
export function csvRecords(text: string): number {
  let rows = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 34) quoted = !quoted;
    else if (ch === 10 && !quoted) rows++;
  }
  return rows;
}

/** `attachment; filename="board-2026-01-01.csv"` to the file name, or a plain default. */
export const fileNameOf = (header: string | null, fallback: string) => /filename="([^"\r\n]{1,100})"/.exec(header ?? '')?.[1] ?? fallback;

async function failure(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as {error?: string; message?: string; fields?: Record<string, string>} | null;
  return new ApiError(body?.message ?? `Request failed (${res.status})`, res.status, body?.error ?? codeForStatus(res.status), body?.fields, undefined, parseRetryAfter(res.headers.get('retry-after')));
}

/**
 * Fetches every page and builds the file. `get` is `siteFetch` in the app (the session travels only through it).
 * `onProgress` gets the cards (JSON) or rows (CSV) read so far.
 */
export async function exportBoard(
  boardId: number,
  format: ExportFormat,
  get: (url: string) => Promise<Response>,
  onProgress?: (count: number) => void
): Promise<{blob: Blob; fileName: string; count: number}> {
  const jsonPages: JsonPage[] = [];
  const csvPages: string[] = [];
  let fileName = `board.${format}`;
  let cursor: string | null = 'start';
  let count = 0;
  for (let page = 0; cursor !== null; page++) {
    if (page >= MAX_EXPORT_PAGES) throw new Error('The export is too large to finish. Try again later.');
    let res: Response;
    try {
      res = await get(`/site-api/boards/${boardId}/export.${format}?cursor=${encodeURIComponent(cursor)}`);
    } catch {
      throw new ApiError('We could not reach the server.', 0, 'network');
    }
    if (!res.ok) throw await failure(res);
    if (page === 0) fileName = fileNameOf(res.headers.get('content-disposition'), fileName);
    let next: string | null;
    if (format === 'json') {
      const body = (await res.json()) as JsonPage;
      jsonPages.push(body);
      count += body.cards.length;
      next = body.next ?? null;
    } else {
      const text = await res.text();
      csvPages.push(text);
      count += Math.max(0, csvRecords(text) - (page === 0 ? 1 : 0));
      next = res.headers.get('x-export-next');
    }
    if (next !== null && next === cursor) throw new Error('The export did not move forward. Start it again.');
    cursor = next || null;
    onProgress?.(count);
  }
  const blob =
    format === 'json'
      ? new Blob([JSON.stringify(assembleJson(jsonPages))], {type: 'application/json'})
      : new Blob([joinCsv(csvPages)], {type: 'text/csv;charset=utf-8'});
  return {blob, fileName, count};
}
