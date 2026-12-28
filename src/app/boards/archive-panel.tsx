import {useInfiniteQuery, useMutation, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Button, Drawer, EmptyState, ErrorNote, Icon, LoadingBlock, SearchInput, SegmentedControl, useToast} from '../../portal/ui';
import {call} from '../api';
import {useWriteCooldown} from '../write-cooldown';
import {countLabel, groupByWhen, matchesSearch} from './archive-logic';
import {backgroundStyle} from './background';
import settingsCss from './settings.css?url';
import {loadStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(settingsCss);

type ArchivedCard = {id: number; title: string; laneId: number; laneName: string; laneColor: string | null; laneArchived: boolean; archivedAt: string | null};
type CardsPage = {items: ArchivedCard[]; canRestore: boolean; nextBefore: number | null};
export type ArchivedBoard = {id: number; name: string; visibility: string; bgKind: string; bgColor1: string; bgColor2: string; bgAngle: number; archivedAt: string | null; canRestore: boolean};
type ArchivedLane = {id: number; name: string; cardCount: number; archivedAt: string | null};
type LanesPage = {items: ArchivedLane[]; canRestore: boolean; nextBefore: number | null};
type BoardsPage = {items: ArchivedBoard[]; nextBefore: number | null};
type Restored = {id: number; title: string; laneName: string};

const HEX = /^#[0-9a-fA-F]{6}$/;
/** The list's colour on the row's dot, through the CSSOM (the CSP blocks style="" attributes). */
const dot = (color: string | null) => (el: HTMLElement | null) => { if (el && color && HEX.test(color)) el.style.setProperty('--dot', color); };

const useArchivedCards = (boardId: number, open: boolean) =>
  useInfiniteQuery({
    queryKey: ['archived-cards', boardId],
    queryFn: ({pageParam}) => call<CardsPage>('GET', `/boards/${boardId}/archived-cards?before=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last: CardsPage) => last.nextBefore ?? undefined,
    enabled: open,
    gcTime: 0,
  });

const useArchivedLanes = (boardId: number, open: boolean) =>
  useInfiniteQuery({
    queryKey: ['archived-lanes', boardId],
    queryFn: ({pageParam}) => call<LanesPage>('GET', `/boards/${boardId}/archived-lanes?before=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last: LanesPage) => last.nextBefore ?? undefined,
    enabled: open,
    gcTime: 0,
  });

function MoreButton({query}: {query: {hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => unknown}}) {
  const t = useT();
  if (!query.hasNextPage) return null;
  return (
    <div className="load-more">
      <Button variant="secondary" pending={query.isFetchingNextPage} pendingLabel={t('common.loading')} onClick={() => void query.fetchNextPage()}>
        {t('bx.archive.more')}
      </Button>
    </div>
  );
}

/** The board's archived cards, grouped by when, with Restore; a restored card says so in place, with Undo. */
function ArchivedCards({boardId, query, search}: {boardId: number; query: ReturnType<typeof useArchivedCards>; search: string}) {
  const t = useT();
  const {errorMessage, formatRelative} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [restored, setRestored] = useState<Restored[]>([]);
  const cooldown = useWriteCooldown();
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({queryKey: ['archived-cards', boardId]}),
      queryClient.invalidateQueries({queryKey: ['archived-lanes', boardId]}),
      queryClient.invalidateQueries({queryKey: ['board', boardId]}),
    ]);
  const restore = useMutation({
    mutationFn: (card: ArchivedCard) => call('POST', `/cards/${card.id}/restore`),
    onMutate: card => setBusyId(card.id),
    onSuccess: async (_, card) => {
      setRestored(list => [{id: card.id, title: card.title, laneName: card.laneName}, ...list.filter(r => r.id !== card.id)].slice(0, 3));
      await refresh();
    },
    onError: error => toast.danger(errorMessage(error)),
    onSettled: () => setBusyId(null),
  });
  const undo = useMutation({
    mutationFn: (id: number) => call('POST', `/cards/${id}/archive`),
    onMutate: id => setBusyId(id),
    onSuccess: async (_, id) => {
      setRestored(list => list.filter(r => r.id !== id));
      toast.success(t('bx.archive.undone'));
      await refresh();
    },
    onError: error => toast.danger(errorMessage(error)),
    onSettled: () => setBusyId(null),
  });
  const restoreLane = useMutation({
    mutationFn: (card: ArchivedCard) => call('POST', `/lanes/${card.laneId}/restore`),
    onMutate: card => setBusyId(card.id),
    onSuccess: async () => {
      toast.success(t('bx.archive.laneRestored'));
      await refresh();
    },
    onError: error => toast.danger(errorMessage(error)),
    onSettled: () => setBusyId(null),
  });
  const items = query.data?.pages.flatMap(p => p.items);
  const canRestore = query.data?.pages[0]?.canRestore ?? false;
  const blocked = (id: number) => (busyId !== null && busyId !== id) || cooldown.blocked;
  const done = restored.length > 0 && (
    <ul className="lf-arch-done" role="status" aria-label={t('bx.archive.restored')}>
      {restored.map(r => (
        <li key={r.id} className="lf-arch-done-row">
          <Icon name="check-circle" size={18} />
          <span className="lf-arch-done-text" dir="auto">{t('bx.archive.backIn', {title: r.title, lane: r.laneName})}</span>
          <Button size="sm" variant="ghost" pending={undo.isPending && busyId === r.id} pendingLabel={t('common.loading')} disabled={blocked(r.id)} onClick={() => undo.mutate(r.id)}>
            {t('card.undo')}
          </Button>
        </li>
      ))}
    </ul>
  );
  if (query.isPending) return <LoadingBlock rows={3} />;
  if (query.error && !items?.length) return <ErrorNote error={query.error} title={t('states.loadError')} />;
  if (!items?.length) {
    return (
      <>
        {done}
        <EmptyState icon="archive" title={t('bx.archive.noCards')}>{t('bx.archive.noCardsBody')}</EmptyState>
      </>
    );
  }
  const shown = items.filter(card => matchesSearch(`${card.title} ${card.laneName}`, search));
  return (
    <>
      {done}
      {shown.length === 0 ? (
        <p className="lf-arch-none">{t('bx.archive.noMatch')}</p>
      ) : (
        groupByWhen(shown).map(({group, items: rows}) => (
          <section key={group} className="lf-arch-group" aria-labelledby={`lf-arch-${group}`}>
            <h3 id={`lf-arch-${group}`} className="lf-arch-h">{t(`bx.archive.${group === 'week' ? 'thisWeek' : group}`)}</h3>
            <ul className="lf-arch-list">
              {rows.map(card => (
                <li key={card.id} className="lf-arch-row">
                  <i className="lf-arch-dot" data-colored={card.laneColor && !card.laneArchived ? '' : undefined} data-hidden={card.laneArchived ? '' : undefined} ref={dot(card.laneColor)} aria-hidden="true" />
                  <span className="lf-arch-text">
                    <span className="lf-arch-title" dir="auto">{card.title}</span>
                    {card.laneArchived ? (
                      <span className="lf-arch-meta is-warn" dir="auto">{t('bx.archive.listArchived', {lane: card.laneName})}</span>
                    ) : (
                      <span className="lf-arch-meta" dir="auto">
                        {card.laneName}
                        {card.archivedAt ? ` · ${formatRelative(card.archivedAt)}` : ''}
                      </span>
                    )}
                  </span>
                  {canRestore &&
                    (card.laneArchived ? (
                      <Button size="sm" variant="secondary" pending={restoreLane.isPending && busyId === card.id} pendingLabel={t('bx.restoring')} disabled={blocked(card.id)} onClick={() => restoreLane.mutate(card)}>
                        {t('bx.archive.restoreList')}
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" pending={restore.isPending && busyId === card.id} pendingLabel={t('bx.restoring')} disabled={blocked(card.id)} onClick={() => restore.mutate(card)}>
                        {t('bx.archive.restore')}
                      </Button>
                    ))}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <MoreButton query={query} />
    </>
  );
}

/** The board's archived lanes, with Restore (lane returns at the end of the board, cards as they were). */
function ArchivedLanes({boardId, query, search}: {boardId: number; query: ReturnType<typeof useArchivedLanes>; search: string}) {
  const t = useT();
  const {errorMessage, formatRelative} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<number | null>(null);
  const cooldown = useWriteCooldown();
  const restore = useMutation({
    mutationFn: (id: number) => call('POST', `/lanes/${id}/restore`),
    onMutate: id => setBusyId(id),
    onSuccess: async () => {
      toast.success(t('bx.archive.laneRestored'));
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['archived-lanes', boardId]}),
        queryClient.invalidateQueries({queryKey: ['archived-cards', boardId]}),
        queryClient.invalidateQueries({queryKey: ['board', boardId]}),
      ]);
    },
    onError: error => toast.danger(errorMessage(error)),
    onSettled: () => setBusyId(null),
  });
  const items = query.data?.pages.flatMap(p => p.items);
  const canRestore = query.data?.pages[0]?.canRestore ?? false;
  if (query.isPending) return <LoadingBlock rows={2} />;
  if (query.error && !items?.length) return <ErrorNote error={query.error} title={t('states.loadError')} />;
  if (!items?.length) return <EmptyState icon="archive" title={t('bx.archive.noLanes')}>{t('bx.archive.noLanesBody')}</EmptyState>;
  const shown = items.filter(lane => matchesSearch(lane.name, search));
  return (
    <>
      {shown.length === 0 ? (
        <p className="lf-arch-none">{t('bx.archive.noMatch')}</p>
      ) : (
        groupByWhen(shown).map(({group, items: rows}) => (
          <section key={group} className="lf-arch-group" aria-labelledby={`lf-archl-${group}`}>
            <h3 id={`lf-archl-${group}`} className="lf-arch-h">{t(`bx.archive.${group === 'week' ? 'thisWeek' : group}`)}</h3>
            <ul className="lf-arch-list">
              {rows.map(lane => (
                <li key={lane.id} className="lf-arch-row">
                  <Icon name="layout-kanban" size={16} />
                  <span className="lf-arch-text">
                    <span className="lf-arch-title" dir="auto">{lane.name}</span>
                    <span className="lf-arch-meta">
                      {t('bx.archive.laneCards', {count: lane.cardCount})}
                      {lane.archivedAt ? ` · ${formatRelative(lane.archivedAt)}` : ''}
                    </span>
                  </span>
                  {canRestore && (
                    <Button size="sm" variant="secondary" pending={busyId === lane.id} pendingLabel={t('bx.restoring')} disabled={(busyId !== null && busyId !== lane.id) || cooldown.blocked} onClick={() => restore.mutate(lane.id)}>
                      {t('bx.archive.restore')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <MoreButton query={query} />
    </>
  );
}

/**
 * The board's archive, a side panel opened from the sidebar's "Archived cards" item: Cards and Lists tabs (with how many),
 * a search over what is loaded, rows grouped by when they were archived, Restore on each (and Restore list for a card
 * whose list is archived too). Both lists load when the panel opens (keyset pages of 30).
 */
export function ArchivedCardsDrawer({boardId, open, onClose}: {boardId: number; open: boolean; onClose: () => void}) {
  const t = useT();
  const [tab, setTab] = useState<'cards' | 'lists'>('cards');
  const [search, setSearch] = useState('');
  const cards = useArchivedCards(boardId, open);
  const lanes = useArchivedLanes(boardId, open);
  const count = (q: {data?: {pages: {items: unknown[]}[]}; hasNextPage: boolean; isPending: boolean}) =>
    q.isPending ? null : countLabel(q.data?.pages.reduce((n, p) => n + p.items.length, 0) ?? 0, q.hasNextPage);
  const tabLabel = (label: string, n: string | null) => (
    <span className="lf-arch-tab">
      {label}
      {n !== null && <span className="lf-arch-count">{n}</span>}
    </span>
  );
  return (
    <Drawer open={open} onClose={onClose} title={t('bx.archive.title')} description={t('bx.archive.drawerHint')}>
      <div className="lf-arch">
        <div className="lf-arch-tools">
          <SegmentedControl
            label={t('bx.archive.view')}
            value={tab}
            onChange={setTab}
            options={[
              {value: 'cards', label: tabLabel(t('bx.archive.tabCards'), count(cards))},
              {value: 'lists', label: tabLabel(t('bx.archive.tabLists'), count(lanes))},
            ]}
          />
          <SearchInput
            label={tab === 'cards' ? t('bx.archive.search') : t('bx.archive.searchLists')}
            placeholder={tab === 'cards' ? t('bx.archive.search') : t('bx.archive.searchLists')}
            value={search}
            maxLength={200}
            onChange={event => setSearch(event.target.value)}
          />
        </div>
        {tab === 'cards' ? <ArchivedCards boardId={boardId} query={cards} search={search} /> : <ArchivedLanes boardId={boardId} query={lanes} search={search} />}
      </div>
    </Drawer>
  );
}

/** The workspace's archived boards (keyset, 30 a page). The boards list's slim row reads the same cache for its count. */
export const useArchivedBoards = (workspaceId: number, enabled: boolean) =>
  useInfiniteQuery({
    queryKey: ['archived-boards', workspaceId],
    queryFn: ({pageParam}) => call<BoardsPage>('GET', `/workspaces/${workspaceId}/boards/archived?before=${pageParam}`),
    initialPageParam: 0,
    getNextPageParam: (last: BoardsPage) => last.nextBefore ?? undefined,
    enabled: enabled && workspaceId > 0,
    gcTime: 0,
  });

/** Archived boards of a workspace, with Restore (board admins); opened from the boards list. */
export function ArchivedBoards({workspaceId, open}: {workspaceId: number; open: boolean}) {
  const t = useT();
  const {errorMessage, formatRelative} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<number | null>(null);
  const query = useArchivedBoards(workspaceId, open);
  const cooldown = useWriteCooldown();
  const restore = useMutation({
    mutationFn: (id: number) => call('PATCH', `/boards/${id}`, {archived: false}),
    onMutate: id => setBusyId(id),
    onSuccess: async () => {
      toast.success(t('bx.archive.boardRestored'));
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['archived-boards', workspaceId]}),
        queryClient.invalidateQueries({queryKey: ['boards', workspaceId]}),
      ]);
    },
    onError: error => toast.danger(errorMessage(error)),
    onSettled: () => setBusyId(null),
  });
  const items = query.data?.pages.flatMap(p => p.items);
  if (!open) return null;
  if (query.isPending) return <LoadingBlock rows={2} />;
  if (query.error && !items?.length) return <ErrorNote error={query.error} title={t('states.loadError')} />;
  if (!items?.length) return <EmptyState icon="archive" title={t('bx.archive.noBoards')}>{t('bx.archive.noBoardsBody')}</EmptyState>;
  return (
    <>
      <ul className="lf-archive-list" aria-label={t('bx.archive.boards')}>
        {items.map(board => (
          <li key={board.id} className="lf-archive-row">
            <span className="lf-board-swatch lf-archive-swatch" aria-hidden="true" ref={node => backgroundStyle(node, board)} />
            <div className="lf-archive-text">
              <span className="lf-archive-title" dir="auto">{board.name}</span>
              {board.archivedAt && <span className="lf-settings-sub">{t('bx.archive.when', {when: formatRelative(board.archivedAt)})}</span>}
            </div>
            {board.canRestore && (
              <Button size="sm" variant="secondary" pending={busyId === board.id} pendingLabel={t('bx.restoring')} disabled={(busyId !== null && busyId !== board.id) || cooldown.blocked} onClick={() => restore.mutate(board.id)}>
                {t('bx.archive.restore')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {query.hasNextPage && (
        <div className="load-more">
          <Button variant="secondary" pending={query.isFetchingNextPage} pendingLabel={t('common.loading')} onClick={() => void query.fetchNextPage()}>
            {t('bx.archive.more')}
          </Button>
        </div>
      )}
    </>
  );
}
