import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {requireAuth, withDb, withViewer} from '../../../platform/guards';
import {getBoard, laneCards, listBoards, listWorkspaces} from '../../services/boards';
import {searchCards} from '../../services/search';
import {idOf} from '../../services/token-clients';
import {cardSummary, type WebCard} from './shapes';
import {pageQuery, reading, served, site, type V1Env} from './support';

/**
 * Reading workspaces, boards and lists (docs/api-contract-mobile-v1.md). Every answer comes from the website's own
 * read (`src/server/services/`), so access is the website's: a workspace or board the person can't see is a 404.
 *
 *   GET /workspaces                          my workspaces
 *   GET /workspaces/:id/boards?after=&limit= boards I can see, newest first (30 a page)
 *   GET /boards/:id                          its open lists with their first cards (15 each)
 *   GET /lists/:id/cards?after=              a list's next cards (30 a page)
 *   GET /workspaces/:id/search?q=&order=&after=   cards found with the app's search operators (20 a page)
 */
const BOARDS_PAGE = 30;

type WebWorkspace = {id: number; name: string; plan: string; role: string};
type WebBoardItem = {id: number; name: string; visibility: string; starred: boolean};
type WebBoard = {
  board: {id: number; workspaceId: number; name: string; visibility: string; archived: boolean; role: string; canWrite: boolean};
  lanes: (({id: number; name: string; cardCount: number; cards: (WebCard & {position: string})[]; hasMore: boolean}))[];
};
type WebSearchCard = {id: number; number: number | null; title: string; boardId: number; boardName: string; laneName: string; dueDate: string | null; completed: boolean; priority: string; archived: boolean; labels: {id: number; name: string}[]; matchedIn: string | null; snippet: string | null};

const searchQuery = validator('query', value => ({
  q: typeof value.q === 'string' ? value.q.slice(0, 1000) : '',
  order: typeof value.order === 'string' ? value.order : '',
  after: typeof value.after === 'string' ? value.after.slice(0, 200) : '',
}));

export const boards = new Hono<V1Env>()
  .get('/workspaces', withViewer, requireAuth, withDb, reading, async c => {
    const out = await served<{items: WebWorkspace[]}>(listWorkspaces(site(c)));
    if (!out.ok) return out.res;
    return c.json({items: out.body.items.map(w => ({id: w.id, name: w.name, role: w.role, plan: w.plan}))});
  })

  .get('/workspaces/:id/boards', withViewer, requireAuth, withDb, reading, pageQuery(BOARDS_PAGE), async c => {
    const {after, limit} = c.req.valid('query');
    const out = await served<{items: WebBoardItem[]; nextBefore: number | null}>(listBoards(site(c), idOf(c.req.param('id')), idOf(after)));
    if (!out.ok) return out.res;
    // A shorter page than the website's: the next page starts after the last board shown (the keyset is the id).
    const page = out.body.items.slice(0, limit);
    const next = page.length < out.body.items.length ? page.at(-1)!.id : out.body.nextBefore;
    return c.json({
      items: page.map(b => ({id: b.id, name: b.name, visibility: b.visibility, starred: b.starred})),
      next: next === null ? null : String(next),
    });
  })

  .get('/boards/:id', withViewer, requireAuth, withDb, reading, async c => {
    const out = await served<WebBoard>(getBoard(site(c), idOf(c.req.param('id'))));
    if (!out.ok) return out.res;
    const {board, lanes} = out.body;
    return c.json({
      board: {id: board.id, workspaceId: board.workspaceId, name: board.name, visibility: board.visibility, archived: board.archived, role: board.role, canWrite: board.canWrite},
      lists: lanes.map(l => {
        const last = l.cards.at(-1);
        return {
          id: l.id,
          name: l.name,
          cardCount: l.cardCount,
          cards: l.cards.map(cardSummary),
          // More cards than shown: `GET /lists/:id/cards?after=<next>` (no `after` when none of its cards were shown yet).
          more: l.hasMore,
          next: l.hasMore && last ? `${last.position}|${last.id}` : null,
        };
      }),
    });
  })

  .get('/lists/:id/cards', withViewer, requireAuth, withDb, reading, pageQuery(30), async c => {
    const out = await served<{items: WebCard[]; next: string | null}>(laneCards(site(c), idOf(c.req.param('id')), c.req.valid('query').after));
    if (!out.ok) return out.res;
    return c.json({items: out.body.items.map(cardSummary), next: out.body.next});
  })

  .get('/workspaces/:id/search', withViewer, requireAuth, withDb, reading, searchQuery, async c => {
    const {q, order, after} = c.req.valid('query');
    const out = await served<{cards: WebSearchCard[]; nextBefore: string | null}>(searchCards(site(c), idOf(c.req.param('id')), {q, order, before: after, today: ''}));
    if (!out.ok) return out.res;
    return c.json({
      items: out.body.cards.map(r => ({
        id: r.id,
        number: r.number,
        title: r.title,
        board: {id: r.boardId, name: r.boardName},
        list: r.laneName,
        dueDate: r.dueDate,
        done: r.completed,
        priority: r.priority,
        archived: r.archived,
        labels: r.labels.map(l => l.name),
        ...(r.matchedIn ? {matchedIn: r.matchedIn} : {}),
        ...(r.snippet ? {snippet: r.snippet} : {}),
      })),
      next: out.body.nextBefore,
    });
  });
