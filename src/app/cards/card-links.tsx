import {keepPreviousData, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useId, useMemo, useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Button, Field, Icon, IconButton, Modal, Select, useToast} from '../../portal/ui';
import {call} from '../api';
import {useBoardTarget} from './board-target';
import {useNavigate} from '../nav';
import {searchQuery} from '../palette/queries';
import {boardQuery} from '../queries';
import {loadStyles} from '../styles';
import {useDebounced} from '../use-debounced';
import {Section, useAction} from './parts';
import type {DetailT} from './use-card';
import linksCss from './card-links.css?url';

// This module's CSS loads with the card panel's chunk (styles.ts).
void loadStyles(linksCss);

/**
 * Linked cards and "Mirrored on" in the card panel (docs/product/features/card-links.md). Links: relates to, duplicates,
 * duplicated by; never blocking. Each shows the other card's number, title, board › list and done / archived state, and
 * opens it; a card the viewer can't open is "A card you can't open" with nothing of it. Writers link a card (a search of
 * this workspace by title or #number) and remove a link with Undo. "Mirror to board…" shows the card on another board.
 */

type LinkKind = 'relates' | 'duplicates' | 'duplicated_by';
type LinkT = {
  id: number;
  kind: LinkKind;
  card: {id: number; number: number | null; title: string; boardId: number; boardName: string; laneName: string; completed: boolean; archived: boolean} | null;
};
type MirroredT = {id: number; boardId: number; boardName: string; laneName: string};
type LinksT = {links: LinkT[]; mirrors: MirroredT[]; canWrite: boolean};

const KINDS: LinkKind[] = ['relates', 'duplicates', 'duplicated_by'];

/** Re-read whenever the card's rev moves (every link or mirror write stamps it, and the board sync re-reads the panel). */
const linksQuery = (cardId: number, rev: string | undefined) => ({
  queryKey: ['card-links', cardId, rev ?? ''] as const,
  queryFn: () => call<LinksT>('GET', `/cards/${cardId}/links`),
  staleTime: 15_000,
  placeholderData: keepPreviousData,
});

export function CardLinks({detail}: {detail: DetailT}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {busy, run} = useAction();
  const cardId = detail.card.id;
  const query = useQuery(linksQuery(cardId, detail.card.rev));
  const board = useQuery(boardQuery(detail.card.boardId)).data?.board;
  const [adding, setAdding] = useState(false);
  // Escape or Close in the picker gives focus back to the "Link a card" button that opened it.
  const addButton = useRef<HTMLButtonElement>(null);
  const backToAdd = useRef(false);
  useEffect(() => {
    if (!adding && backToAdd.current) {
      backToAdd.current = false;
      addButton.current?.focus();
    }
  }, [adding]);
  const closePicker = () => {
    backToAdd.current = true;
    setAdding(false);
  };
  const [mirroring, setMirroring] = useState(false);
  const data = query.data;
  const canWrite = data?.canWrite === true && detail.canWrite;
  // A guest sees only the boards they were added to: no workspace search to find a card with.
  const canSearch = canWrite && board !== undefined && !board.guest;
  const refresh = () => queryClient.invalidateQueries({queryKey: ['card-links', cardId]});
  const open = (card: NonNullable<LinkT['card']>) => void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(card.boardId), cardId: String(card.id)}});

  const add = async (otherId: number, kind: LinkKind) => {
    await call('POST', `/cards/${cardId}/links`, {cardId: otherId, kind});
    await refresh();
  };
  const remove = (link: LinkT) =>
    run(`rm-${link.id}`, async () => {
      await call('DELETE', `/cards/${cardId}/links/${link.id}`);
      await refresh();
      const other = link.card;
      toast.success(
        t('cl.removed'),
        other ? {action: {label: t('card.undo'), onSelect: () => void add(other.id, link.kind).catch(error => toast.danger(errorMessage(error)))}} : undefined
      );
    });

  return (
    <>
      <Section
        id="cd-links"
        icon="link"
        title={t('cl.title')}
        actions={
          canSearch ? (
            <Button ref={addButton} size="sm" variant="secondary" icon="plus" aria-expanded={adding} aria-controls="cd-link-picker" onClick={() => setAdding(v => !v)}>
              {t('cl.add')}
            </Button>
          ) : undefined
        }>
        {adding && board && (
          <LinkPicker
            workspaceId={board.workspaceId}
            cardId={cardId}
            linked={new Set((data?.links ?? []).flatMap(l => (l.card ? [l.card.id] : [])))}
            onAdd={add}
            onClose={closePicker}
          />
        )}
        {query.isError && !data && <p className="field-error" role="alert">{t('states.loadError')}</p>}
        {data && data.links.length === 0 && !adding && <p className="cd-none">{t('cl.none')}</p>}
        {data && data.links.length > 0 && (
          <ul className="cd-links">
            {data.links.map(link => (
              <li key={link.id} className="cd-link">
                <span className="cd-link-kind">{t(`cl.kind.${link.kind}` as 'cl.kind.relates')}</span>
                {link.card ? (
                  <button type="button" className="cd-link-open" onClick={() => open(link.card!)}>
                    <span className="cd-link-title" dir="auto">
                      {link.card.number != null && <span className="cd-link-num">#{link.card.number}</span>}
                      {link.card.title}
                    </span>
                    <span className="cd-link-where" dir="auto">
                      {link.card.boardName} › {link.card.laneName}
                    </span>
                  </button>
                ) : (
                  <span className="cd-link-locked">
                    <Icon name="lock" size={14} />
                    {t('cl.cantOpen')}
                  </span>
                )}
                {link.card?.completed && <span className="cd-link-badge">{t('cl.done')}</span>}
                {link.card?.archived && <span className="cd-link-badge" data-tone="warning">{t('cl.archived')}</span>}
                {canWrite && (
                  <IconButton
                    icon="x"
                    size="sm"
                    label={link.card ? t('cl.remove', {title: link.card.title}) : t('cl.removeHidden')}
                    disabled={busy === `rm-${link.id}`}
                    aria-busy={busy === `rm-${link.id}` || undefined}
                    onClick={() => void remove(link)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        id="cd-mirrors"
        icon="layers"
        title={t('cm.title')}
        actions={
          detail.canWrite && !detail.card.archived && board && !board.guest ? (
            <Button size="sm" variant="secondary" icon="plus" className="cd-mirror-open" aria-haspopup="dialog" onClick={() => setMirroring(true)}>
              {t('cm.add')}
            </Button>
          ) : undefined
        }>
        {data && data.mirrors.length === 0 && <p className="cd-none">{t('cm.none')}</p>}
        {data && data.mirrors.length > 0 && (
          <ul className="cd-links">
            {data.mirrors.map(m => (
              <li key={m.id} className="cd-link">
                <button type="button" className="cd-link-open" onClick={() => void navigate({to: '/b/$boardId', params: {boardId: String(m.boardId)}})}>
                  <span className="cd-link-title" dir="auto">{m.boardName}</span>
                  <span className="cd-link-where" dir="auto">{m.laneName}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {board && (
        <MirrorDialog
          open={mirroring}
          cardId={cardId}
          workspaceId={board.workspaceId}
          boardId={detail.card.boardId}
          onClose={() => setMirroring(false)}
          onDone={refresh}
        />
      )}
    </>
  );
}

/** "Link a card": the link kind, then a search of this workspace (title or #number); a result's button links it. */
function LinkPicker({workspaceId, cardId, linked, onAdd, onClose}: {workspaceId: number; cardId: number; linked: Set<number>; onAdd: (otherId: number, kind: LinkKind) => Promise<void>; onClose: () => void}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const id = useId();
  const [kind, setKind] = useState<LinkKind>('relates');
  const [text, setText] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const q = useDebounced(text.trim(), 250);
  const ready = q.length >= 2 || /^#?\d+$/.test(q);
  const search = useQuery({...searchQuery(workspaceId, q), enabled: ready});
  const results = useMemo(() => (search.data?.cards ?? []).filter(c => c.id !== cardId && !linked.has(c.id)), [search.data, cardId, linked]);
  const pick = async (otherId: number, title: string) => {
    if (pending !== null) return;
    setPending(otherId);
    setStatus('');
    try {
      await onAdd(otherId, kind);
      toast.success(t('cl.added'));
      setText('');
      setStatus(t('cl.addedTitle', {title}));
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="cd-link-picker" id="cd-link-picker">
      <Field id={`${id}-kind`} label={t('cl.kindLabel')}>
        <Select id={`${id}-kind`} value={kind} onChange={event => setKind(event.target.value as LinkKind)} options={KINDS.map(k => ({value: k, label: t(`cl.kind.${k}` as 'cl.kind.relates')}))} />
      </Field>
      <Field id={`${id}-q`} label={t('cl.search')} hint={t('cl.searchHint')}>
        <input
          ref={input}
          id={`${id}-q`}
          className="input"
          type="search"
          autoComplete="off"
          maxLength={200}
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
      </Field>
      {ready && search.isError && <p className="field-error" role="alert">{t('cl.searchFailed')}</p>}
      {ready && search.data && results.length === 0 && <p className="cd-none">{t('cl.searchEmpty')}</p>}
      {results.length > 0 && (
        <ul className="cd-links cd-link-results" aria-label={t('cl.results')}>
          {results.map(card => (
            <li key={card.id} className="cd-link">
              <span className="cd-link-text">
                <span className="cd-link-title" dir="auto">
                  {card.number != null && <span className="cd-link-num">#{card.number}</span>}
                  {card.title}
                </span>
                <span className="cd-link-where" dir="auto">
                  {card.boardName} › {card.laneName}
                </span>
              </span>
              <Button size="sm" variant="secondary" pending={pending === card.id} pendingLabel={t('common.saving')} disabled={pending !== null && pending !== card.id} aria-label={t('cl.pick', {title: card.title})} onClick={() => void pick(card.id, card.title)}>
                {t('cl.pickShort')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="form-status">
        {status}
      </p>
      <Button size="sm" variant="ghost" onClick={onClose}>
        {t('common.close')}
      </Button>
    </div>
  );
}

/** "Mirror to board…": another board of this workspace and one of its lists; the card itself stays where it is. */
function MirrorDialog({open, cardId, workspaceId, boardId, onClose, onDone}: {open: boolean; cardId: number; workspaceId: number; boardId: number; onClose: () => void; onDone: () => Promise<void>}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const queryClient = useQueryClient();
  const target = useBoardTarget(workspaceId, boardId, open);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const [boardError, setBoardError] = useState('');
  useEffect(() => {
    if (open) {
      setStatus('');
      setBoardError('');
    }
  }, [open]);
  // The card's own board is never a choice: pick the first other board as soon as they are known.
  const {other, boards, setBoardId} = target;
  useEffect(() => {
    if (open && !other && boards.length > 0) setBoardId(boards[0]!.id);
  }, [open, other, boards, setBoardId]);
  const laneError = target.lanesFailed ? t('card.moveLanesFailed') : target.viewOnly || target.archived ? t('cm.viewOnly') : '';
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!target.other) {
      setBoardError(t('cm.boardRequired'));
      document.getElementById('cm-board')?.focus();
      return;
    }
    if (!target.ready) {
      setStatus(laneError || t('cm.listRequired'));
      return;
    }
    setPending(true);
    setStatus('');
    try {
      await call('POST', `/cards/${cardId}/mirrors`, {boardId: target.boardId, laneId: target.laneId});
      await Promise.all([onDone(), queryClient.invalidateQueries({queryKey: ['board', target.boardId]})]);
      toast.success(t('cm.added', {board: target.name}));
      onClose();
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      dismissible={!pending}
      size="sm"
      title={t('cm.dialogTitle')}
      description={t('cm.dialogBody')}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form="cm-form" pending={pending} pendingLabel={t('cm.submitting')} disabled={boards.length === 0}>
            {t('cm.submit')}
          </Button>
        </>
      }>
      <form id="cm-form" noValidate onSubmit={event => void submit(event)}>
        {boards.length === 0 ? (
          <p className="cd-none">{t('cm.noBoards')}</p>
        ) : (
          <>
            <Field id="cm-board" label={t('cm.board')} error={boardError || undefined} hint={target.hasMore ? t('card.moveBoardsMore') : undefined}>
              <Select
                id="cm-board"
                value={target.other ? String(target.boardId) : ''}
                aria-invalid={boardError ? true : undefined}
                onChange={event => {
                  setBoardError('');
                  setBoardId(Number(event.target.value));
                }}
                options={boards.map(b => ({value: String(b.id), label: b.name}))}
              />
            </Field>
            <Field id="cm-list" label={t('cm.list')} hint={target.loadingLanes ? t('card.moveLanesLoading') : undefined} error={laneError || undefined}>
              <Select
                id="cm-list"
                value={String(target.laneId)}
                disabled={target.loadingLanes || target.lanes.length === 0}
                onChange={event => target.setLaneId(Number(event.target.value))}
                options={target.lanes.map(l => ({value: String(l.id), label: l.name}))}
              />
            </Field>
          </>
        )}
        <p role="status" className="form-status">
          {status}
        </p>
      </form>
    </Modal>
  );
}
