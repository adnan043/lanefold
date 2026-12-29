import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import {todayISO} from '../../portal/ui/date';
import {call} from '../api';

/** Wire shapes of `GET /workspaces/:id/search` (`src/server/routes/search.ts`). People carry NO email. */
export type SearchMatchedIn = 'title' | 'description' | 'comment' | 'checklist' | 'attachment';
export type SearchCard = {
  id: number;
  number?: number | null;
  title: string;
  boardId: number;
  boardName: string;
  laneName: string;
  dueDate: string | null;
  completed: boolean;
  priority: string;
  archived?: boolean;
  labels?: {id: number; name: string; colorHex: string}[];
  /** Where the longest word was found; null for a query of operators only. */
  matchedIn?: SearchMatchedIn | null;
  /** A short plain-text window around the word (never HTML). */
  snippet?: string | null;
};
export type SearchBoard = {id: number; name: string; visibility: string};
export type SearchPerson = {id: number; name: string; role: string};
export type SearchResults = {cards: SearchCard[]; boards: SearchBoard[]; people: SearchPerson[]; nextBefore: string | null};
export type SearchOrder = 'updated' | 'due';

const searchPath = (workspaceId: number, q: string, order: SearchOrder, before: string) =>
  `/workspaces/${workspaceId}/search?q=${encodeURIComponent(q)}&order=${order}&today=${todayISO()}${before ? `&before=${encodeURIComponent(before)}` : ''}`;

/** The palette's quick results: the first page, recently updated first. */
export const searchQuery = (workspaceId: number, q: string) =>
  queryOptions({
    queryKey: ['search', workspaceId, q],
    queryFn: () => call<SearchResults>('GET', searchPath(workspaceId, q, 'updated', '')),
    staleTime: 30_000,
    retry: false,
  });

/** The full search screen: keyset pages in the chosen order. */
export const searchPagesQuery = (workspaceId: number, q: string, order: SearchOrder) =>
  infiniteQueryOptions({
    queryKey: ['search-pages', workspaceId, q, order],
    queryFn: ({pageParam}) => call<SearchResults>('GET', searchPath(workspaceId, q, order, pageParam)),
    initialPageParam: '',
    getNextPageParam: last => last.nextBefore ?? undefined,
    staleTime: 30_000,
    retry: false,
  });
