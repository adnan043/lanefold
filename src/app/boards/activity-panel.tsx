import {useInfiniteQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '../nav';
import {Fragment, useEffect, useRef, useSyncExternalStore, type ReactNode} from 'react';

import {useI18n, useT} from '../../i18n';
import type {MessageKey} from '../../i18n/core';
import {Avatar, Button, Drawer, EmptyState, ErrorNote, LoadingBlock} from '../../portal/ui';
import {call} from '../api';
import {loadStyles} from '../styles';
import {type ActivityPage, type BoardActivityItem, type Slot, activitySentence, MARK, splitMarked} from './activity-logic';
import settingsCss from './settings.css?url';

void loadStyles(settingsCss);

/**
 * The board activity feed (docs/product/features/board-activity.md): what happened on the board, newest first, 30 at a
 * time. Opened from the sidebar's Board group, like the archive panel. While open it re-reads when the board's rev moves
 * (any change, ours included), so a new row shows at once.
 */

export const boardActivityKey = (boardId: number) => ['board-activity', boardId] as const;

const useBoardActivity = (boardId: number, open: boolean) =>
  useInfiniteQuery({
    queryKey: boardActivityKey(boardId),
    queryFn: ({pageParam}) => call<ActivityPage>('GET', `/boards/${boardId}/activity${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last: ActivityPage) => last.next ?? undefined,
    enabled: open,
    gcTime: 0,
  });

/** The board's rev in the cache (the board screen keeps it fresh): it moves on every change to the board. */
function useBoardRev(boardId: number): string | null {
  const queryClient = useQueryClient();
  return useSyncExternalStore(
    notify => queryClient.getQueryCache().subscribe(notify),
    () => queryClient.getQueryData<{board?: {rev?: string}}>(['board', boardId])?.board?.rev ?? null,
  );
}

export function BoardActivityDrawer({boardId, open, onClose}: {boardId: number; open: boolean; onClose: () => void}) {
  const t = useT();
  const queryClient = useQueryClient();
  const query = useBoardActivity(boardId, open);
  const rev = useBoardRev(boardId);
  const seen = useRef(rev);
  useEffect(() => {
    if (open && seen.current !== null && rev !== null && rev !== seen.current) void queryClient.invalidateQueries({queryKey: boardActivityKey(boardId)});
    seen.current = rev;
  }, [boardId, open, queryClient, rev]);

  return (
    <Drawer open={open} onClose={onClose} title={t('ba.title')} description={t('ba.description')}>
      <ActivityList boardId={boardId} query={query} onOpenCard={onClose} />
    </Drawer>
  );
}

function ActivityList({boardId, query, onOpenCard}: {boardId: number; query: ReturnType<typeof useBoardActivity>; onOpenCard: () => void}) {
  const t = useT();
  const {formatRelative, formatDateTime} = useI18n();
  const navigate = useNavigate();
  // Pages re-read together after a change: keep each row once, newest first.
  const rows = [...new Map((query.data?.pages ?? []).flatMap(p => p.items).map(r => [r.id, r] as const)).values()];
  if (query.isPending) return <LoadingBlock rows={4} />;
  if (query.error && !rows.length) return <ErrorNote error={query.error} title={t('states.loadError')} />;
  if (!rows.length) {
    return (
      <EmptyState icon="activity" title={t('ba.title')}>
        {t('ba.empty')}
      </EmptyState>
    );
  }
  const open = (item: BoardActivityItem) => {
    if (!item.card) return;
    onOpenCard();
    void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(boardId), cardId: String(item.card.id)}});
  };
  return (
    <div className="lf-act">
      <ul className="lf-act-list">
        {rows.map(item => {
          const who = item.actor ?? (item.flow ? t('ba.byFlow', {flow: item.flow}) : t('ba.someone'));
          const sentence = <Sentence item={item} who={who} />;
          return (
            <li key={item.id} className="lf-act-row">
              <Avatar name={item.actor ?? item.flow ?? '?'} size="sm" />
              <div className="lf-act-body">
                {item.card ? (
                  <button type="button" className="lf-act-text lf-act-link" onClick={() => open(item)}>
                    {sentence}
                  </button>
                ) : (
                  <p className="lf-act-text">{sentence}</p>
                )}
                <time className="lf-act-time" dateTime={item.at} title={formatDateTime(item.at)}>
                  {formatRelative(item.at)}
                </time>
              </div>
            </li>
          );
        })}
      </ul>
      {query.error && <ErrorNote error={query.error} title={t('states.loadError')} />}
      {query.hasNextPage && (
        <Button size="sm" variant="secondary" pending={query.isFetchingNextPage} pendingLabel={t('common.loading')} onClick={() => void query.fetchNextPage()}>
          {t('ba.more')}
        </Button>
      )}
    </div>
  );
}

const GONE: Record<Slot, MessageKey> = {card: 'ba.aCard', list: 'ba.aList', label: 'ba.aLabel', field: 'ba.aField', person: 'ba.someone'};

/** The sentence with the person and the names in bold, in the translation's own word order. */
function Sentence({item, who}: {item: BoardActivityItem; who: string}) {
  const t = useT();
  const s = activitySentence(item);
  const names: Record<string, string> = {name: who};
  const gone = new Set<string>();
  const values: Record<Slot, string | null> = {card: item.card?.title ?? null, list: item.list, label: item.label, field: item.field, person: item.person};
  for (const slot of s.slots) {
    const value = values[slot];
    if (value === null) gone.add(slot);
    names[slot] = value ?? t(GONE[slot]);
  }
  const marked: Record<string, string | number> = {...s.vars};
  for (const key of Object.keys(names)) marked[key] = `${MARK}${key}${MARK}`;
  const parts: ReactNode[] = splitMarked(t(s.key as MessageKey, marked)).map((part, i) =>
    part.slot === null || gone.has(part.slot) ? (
      <Fragment key={i}>{part.slot === null ? part.text : names[part.slot]}</Fragment>
    ) : (
      <strong key={i} className={part.slot === 'name' ? 'lf-act-who' : 'lf-act-name'}>
        {names[part.slot] ?? ''}
      </strong>
    ),
  );
  return <>{parts}</>;
}
