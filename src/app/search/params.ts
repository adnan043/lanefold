import type {SearchOrder} from '../palette/queries';

/** The search screen's URL: `/app/search?q=…&order=due`. Anything else in it is dropped. */
export type SearchParams = {q?: string; order?: SearchOrder};

export function searchParamsOf(raw: Record<string, unknown>): SearchParams {
  const q = typeof raw.q === 'string' ? raw.q.slice(0, 1000) : '';
  return {...(q ? {q} : {}), ...(raw.order === 'due' ? {order: 'due' as const} : {})};
}
