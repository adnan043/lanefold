import {useMutation, useQueryClient, type InfiniteData} from '@tanstack/react-query';
import {useRouterState} from '@tanstack/react-router';
import {useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Menu, type MenuItem, useConfirm, useToast} from '../../portal/ui';
import {call, type BoardData, type BoardSummary} from '../api';
import {useNavigate} from '../nav';
import {SaveBoardTemplateDialog} from '../templates/save-board-template-dialog';

type Page = {items: BoardSummary[]; nextBefore: number | null};

/** The address that opens a board: `/app/b/<id>` (its id only, never its name). */
export const boardLinkUrl = (origin: string, boardId: number): string => `${origin.replace(/\/+$/, '')}/app/b/${boardId}`;

/** Is this path the board's own screen (or a card open on it)? Archiving the open board leaves it for the list. */
export const isOnBoard = (pathname: string, boardId: number): boolean => new RegExp(`^/app/b/${boardId}(/|$)`).test(pathname);

/**
 * Star and unstar, for the boards list and the sidebar menu. Writes run one after the other (a quick double click never
 * lands PUT and DELETE out of order); the list AND an open board's cache are patched at once, and each failure puts
 * back only its own board.
 */
export function useStarBoard(workspaceId: number) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const {errorMessage} = useI18n();
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const patch = (id: number, starred: boolean) => {
    queryClient.setQueryData<InfiniteData<Page>>(['boards', workspaceId], data =>
      data && {...data, pages: data.pages.map(p => ({...p, items: p.items.map(b => (b.id === id ? {...b, starred} : b))}))}
    );
    queryClient.setQueryData<BoardData>(['board', id], data => (data ? {...data, board: {...data.board, starred}} : data));
  };
  return useMutation({
    mutationFn: ({id, starred}: {id: number; starred: boolean}) => {
      const run = chain.current.then(() => call(starred ? 'PUT' : 'DELETE', `/boards/${id}/star`, starred ? {} : undefined));
      chain.current = run.catch(() => undefined);
      return run;
    },
    onMutate: ({id, starred}) => patch(id, starred),
    onError: (error, {id, starred}) => {
      patch(id, !starred);
      toast.danger(errorMessage(error));
    },
  });
}

/**
 * A board's ⋯ menu in the sidebar: star, copy its link, duplicate (writers who are workspace members), archive (board
 * admins, after a confirm). What it offers follows `canCopy` / `canAdmin` from the list; the routes still decide.
 */
export function BoardRowMenu({board, workspaceId}: {board: BoardSummary; workspaceId: number}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pathname = useRouterState({select: s => s.location.pathname});
  const star = useStarBoard(workspaceId);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(boardLinkUrl(window.location.origin, board.id));
      toast.success(t('boards.share.copied'));
    } catch {
      toast.danger(t('boards.linkCopyFailed'));
    }
  };

  const duplicate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const name = t('bx.copyName', {name: board.name.slice(0, 70)}).slice(0, 80);
      const {board: copy} = await call<{board: {id: number}}>('POST', `/boards/${board.id}/duplicate`, {name});
      await queryClient.invalidateQueries({queryKey: ['boards', workspaceId]});
      toast.success(t('bx.duplicated'));
      void navigate({to: '/b/$boardId', params: {boardId: String(copy.id)}});
    } catch (error) {
      toast.danger(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const archive = () =>
    void confirm({
      title: t('boards.archiveTitle', {name: board.name}),
      body: t('boards.archiveBody'),
      confirmLabel: t('boards.archive'),
      action: async () => {
        await call('PATCH', `/boards/${board.id}`, {archived: true});
        const leaving = isOnBoard(pathname, board.id);
        await Promise.all([
          queryClient.invalidateQueries({queryKey: ['boards', workspaceId]}),
          queryClient.invalidateQueries({queryKey: ['archived-boards', workspaceId]}),
        ]);
        toast.success(t('boards.archivedToast'));
        if (leaving) void navigate({to: '/boards'});
      },
    });

  const items: MenuItem[] = [
    {
      label: board.starred ? t('boards.starRemove') : t('boards.starAdd'),
      icon: 'star',
      onSelect: () => star.mutate({id: board.id, starred: !board.starred}),
    },
    {label: t('boards.copyLink'), icon: 'link', onSelect: () => void copyLink()},
    ...(board.canCopy ? [{label: busy ? t('bx.duplicating') : t('bx.duplicate'), icon: 'copy' as const, disabled: busy, onSelect: () => void duplicate()}] : []),
    ...(board.canAdmin ? [{label: t('btpl.save'), icon: 'layout-kanban' as const, onSelect: () => setSaving(true)}] : []),
    ...(board.canAdmin ? (['separator', {label: t('boards.archive'), icon: 'archive' as const, danger: true, onSelect: archive}] as MenuItem[]) : []),
  ];

  return (
    <span className="lf-panel-more">
      <Menu items={items} label={t('boards.menuFor', {name: board.name})} icon="more-vertical" />
      {saving && <SaveBoardTemplateDialog open boardId={board.id} workspaceId={workspaceId} defaultName={board.name} privateBoard={board.visibility === 'private'} onClose={() => setSaving(false)} />}
    </span>
  );
}
