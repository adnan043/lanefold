import {keepPreviousData, useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query';
import {useEffect, useId, useMemo, useRef, useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {Button, Field, Icon, IconButton, ProgressBar, useToast} from '../../portal/ui';
import {ApiError, call} from '../api';
import {useNavigate} from '../nav';
import {searchQuery} from '../palette/queries';
import {boardQuery} from '../queries';
import {loadStyles} from '../styles';
import {useDebounced} from '../use-debounced';
import {syncBoardNow, tracked} from '../use-board-sync';
import {Section, useAction} from './parts';
import type {DetailT} from './use-card';
import linksCss from './card-links.css?url';
import subCardsCss from './sub-cards.css?url';

// This module's CSS loads with the card panel's chunk (styles.ts); it reuses the linked cards' row styles.
void loadStyles(linksCss);
void loadStyles(subCardsCss);

/**
 * Sub-cards in the card panel (docs/product/features/sub-cards.md). A parent lists its sub-cards (done toggle, title,
 * list, opens the card, Remove with Undo) under a progress bar, and writers add one: a new card with just a title (at
 * the bottom of this card's list) or an existing card of this board. A sub-card shows "Sub-card of <parent>" instead,
 * linking to the parent. Viewers see it all read-only. "Convert to sub-card" in a checklist item's menu uses
 * `useConvertToSubCard`.
 */

export type SubCardT = {id: number; number: number | null; title: string; laneId: number; laneName: string; completed: boolean; archived: boolean};
type ParentT = {id: number; number: number | null; title: string; completed: boolean; archived: boolean};
type SubCardsT = {parent: ParentT | null; subCards: SubCardT[]; done: number; total: number; max: number; canWrite: boolean};

const subCardsKey = (cardId: number) => ['sub-cards', cardId] as const;
/** The panel's read; the section re-reads it whenever the board's rev moves (a sub-card changed by anyone, any path). */
const subCardsQuery = (cardId: number) => ({
  queryKey: subCardsKey(cardId),
  queryFn: () => call<SubCardsT>('GET', `/cards/${cardId}/sub-cards`),
  staleTime: 15_000,
  placeholderData: keepPreviousData,
});

/** After a sub-card write: this panel's list, the panel itself (its rev and counters) and the board behind it. */
async function refreshAfter(qc: QueryClient, cardId: number, boardId: number, others: number[] = []) {
  await Promise.all([
    qc.invalidateQueries({queryKey: subCardsKey(cardId)}),
    ...others.map(id => qc.invalidateQueries({queryKey: subCardsKey(id)})),
    syncBoardNow(qc, boardId),
  ]);
}

export function SubCards({detail}: {detail: DetailT}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const {busy, run} = useAction();
  const cardId = detail.card.id;
  const boardId = detail.card.boardId;
  const query = useQuery(subCardsQuery(cardId));
  const board = useQuery({...boardQuery(boardId), select: d => ({rev: d.board.rev, guest: d.board.guest === true, workspaceId: d.board.workspaceId})}).data;
  // Anyone's change on the board (a sub-card ticked, archived, moved): re-read, so progress and rows stay live.
  const rev = board?.rev;
  const seenRev = useRef(rev);
  useEffect(() => {
    if (rev === undefined || rev === seenRev.current) return;
    seenRev.current = rev;
    void qc.invalidateQueries({queryKey: subCardsKey(cardId)});
  }, [rev, cardId, qc]);
  const [mode, setMode] = useState<'none' | 'new' | 'existing'>('none');
  const addButton = useRef<HTMLButtonElement>(null);
  const close = () => {
    setMode('none');
    addButton.current?.focus();
  };
  const data = query.data;
  const canWrite = data?.canWrite === true && detail.canWrite;
  const open = (id: number) => void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(boardId), cardId: String(id)}});

  const link = async (parentId: number, subCardId: number) => {
    await tracked(() => call('POST', `/cards/${parentId}/sub-cards`, {cardId: subCardId}));
    await refreshAfter(qc, parentId, boardId, [subCardId]);
  };
  const unlink = (parentId: number, sub: {id: number; title: string}) =>
    run(`rm-${sub.id}`, async () => {
      await tracked(() => call('DELETE', `/cards/${parentId}/sub-cards/${sub.id}`));
      await refreshAfter(qc, parentId, boardId, [parentId === cardId ? sub.id : parentId]);
      toast.success(t('subcards.removed', {title: sub.title}), {
        action: {label: t('card.undo'), onSelect: () => void link(parentId, sub.id).catch(error => toast.danger(errorMessage(error)))},
      });
    });
  const toggle = (sub: SubCardT) =>
    run(`done-${sub.id}`, async () => {
      await tracked(() => call('PATCH', `/cards/${sub.id}`, {completed: !sub.completed}));
      await refreshAfter(qc, cardId, boardId);
    });

  if (query.isError && !data) return <p className="field-error" role="alert">{t('states.loadError')}</p>;
  if (!data) return null;

  // A sub-card: the parent line only (one level: it never has sub-cards of its own).
  if (data.parent) {
    const parent = data.parent;
    return (
      <div className="cd-subcard-of">
        <Icon name="reply" size={16} />
        <span className="cd-subcard-of-label">{t('subcards.of')}</span>
        <button type="button" className="cd-link-open cd-subcard-of-open" onClick={() => open(parent.id)}>
          <span className="cd-link-title" dir="auto">
            {parent.number != null && <span className="cd-link-num">#{parent.number}</span>}
            {parent.title}
          </span>
        </button>
        {parent.archived && <span className="cd-link-badge" data-tone="warning">{t('cl.archived')}</span>}
        {canWrite && !parent.archived && (
          <IconButton
            icon="x"
            size="sm"
            label={t('subcards.removeFromParent', {title: parent.title})}
            disabled={busy === `rm-${cardId}`}
            aria-busy={busy === `rm-${cardId}` || undefined}
            onClick={() => void unlink(parent.id, {id: cardId, title: detail.card.title})}
          />
        )}
      </div>
    );
  }

  // Read-only and nothing to show: no empty section in a viewer's panel.
  if (!canWrite && data.subCards.length === 0) return null;
  const full = data.subCards.length >= data.max;
  return (
    <Section
      id="cd-subcards"
      icon="rows"
      title={t('subcards.title')}
      actions={
        canWrite ? (
          <>
            <Button ref={addButton} size="sm" variant="secondary" icon="plus" disabled={full} aria-expanded={mode === 'new'} aria-controls="cd-subcard-form" onClick={() => setMode(m => (m === 'new' ? 'none' : 'new'))}>
              {t('subcards.add')}
            </Button>
            {board && !board.guest && (
              <Button size="sm" variant="secondary" icon="search" disabled={full} aria-expanded={mode === 'existing'} aria-controls="cd-subcard-picker" onClick={() => setMode(m => (m === 'existing' ? 'none' : 'existing'))}>
                {t('subcards.addExisting')}
              </Button>
            )}
          </>
        ) : undefined
      }>
      {data.total > 0 && (
        <div className="cd-subcards-progress">
          <span className="cd-subcards-count">{t('subcards.progress', {done: data.done, total: data.total})}</span>
          <ProgressBar value={data.done} max={data.total} label={t('subcards.progressLabel', {done: data.done, total: data.total})} />
        </div>
      )}
      {full && canWrite && <p className="cd-none">{t('subcards.full', {max: data.max})}</p>}
      {mode === 'new' && <NewSubCard cardId={cardId} boardId={boardId} onClose={close} />}
      {mode === 'existing' && board && (
        <ExistingPicker
          workspaceId={board.workspaceId}
          boardId={boardId}
          cardId={cardId}
          taken={new Set(data.subCards.map(s => s.id))}
          onPick={id => link(cardId, id)}
          onClose={close}
        />
      )}
      {data.subCards.length === 0 && mode === 'none' && <p className="cd-none">{t('subcards.none')}</p>}
      {data.subCards.length > 0 && (
        <ul className="cd-links cd-subcards">
          {data.subCards.map(sub => (
            <li key={sub.id} className="cd-link" data-done={sub.completed ? '' : undefined}>
              <button
                type="button"
                role="checkbox"
                className="cd-subcard-done"
                aria-checked={sub.completed}
                aria-label={t(sub.completed ? 'subcards.markIncomplete' : 'subcards.markComplete', {title: sub.title})}
                disabled={!canWrite || sub.archived || busy === `done-${sub.id}`}
                aria-busy={busy === `done-${sub.id}` || undefined}
                onClick={() => void toggle(sub)}>
                <Icon name={sub.completed ? 'check-circle' : 'circle'} size={18} />
              </button>
              <button type="button" className="cd-link-open" onClick={() => open(sub.id)}>
                <span className="cd-link-title" dir="auto">
                  {sub.number != null && <span className="cd-link-num">#{sub.number}</span>}
                  {sub.title}
                </span>
                <span className="cd-link-where" dir="auto">
                  {sub.laneName}
                </span>
              </button>
              {sub.archived && <span className="cd-link-badge" data-tone="warning">{t('cl.archived')}</span>}
              {canWrite && (
                <IconButton
                  icon="x"
                  size="sm"
                  label={t('subcards.remove', {title: sub.title})}
                  disabled={busy === `rm-${sub.id}`}
                  aria-busy={busy === `rm-${sub.id}` || undefined}
                  onClick={() => void unlink(cardId, sub)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** "Add sub-card": a title, Add and Cancel; stays open after Add for the next one (Escape or Cancel closes it). */
function NewSubCard({cardId, boardId, onClose}: {cardId: number; boardId: number; onClose: () => void}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const qc = useQueryClient();
  const id = useId();
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const text = title.trim();
    // The server's rule: 1 to 200 characters.
    if (!text || text.length > 200) {
      setError(text ? t('subcards.titleTooLong') : t('subcards.titleRequired'));
      input.current?.focus();
      return;
    }
    setPending(true);
    setError('');
    setStatus('');
    try {
      await tracked(() => call('POST', `/cards/${cardId}/sub-cards`, {title: text}));
      await refreshAfter(qc, cardId, boardId);
      setTitle('');
      setStatus(t('subcards.added', {title: text}));
      input.current?.focus();
    } catch (err) {
      const field = err instanceof ApiError ? err.fields.title : undefined;
      if (field) setError(field);
      else setStatus(errorMessage(err));
    } finally {
      setPending(false);
    }
  };
  return (
    <form className="cd-link-picker" id="cd-subcard-form" noValidate onSubmit={event => void submit(event)}>
      <Field id={`${id}-title`} label={t('subcards.newTitle')} error={error || undefined}>
        <input
          ref={input}
          className="input"
          type="text"
          autoComplete="off"
          maxLength={200}
          value={title}
          onChange={event => {
            setTitle(event.target.value);
            if (error) setError('');
          }}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              onClose();
            }
          }}
        />
      </Field>
      <div className="cd-subcard-actions">
        <Button type="submit" size="sm" pending={pending} pendingLabel={t('common.saving')}>
          {t('subcards.addSubmit')}
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </div>
      <p role="status" className="form-status">
        {status}
      </p>
    </form>
  );
}

/** "Add existing card": a search of this workspace (title or #number), only cards of this board; a result's button links it. */
function ExistingPicker({workspaceId, boardId, cardId, taken, onPick, onClose}: {workspaceId: number; boardId: number; cardId: number; taken: Set<number>; onPick: (id: number) => Promise<void>; onClose: () => void}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const id = useId();
  const [text, setText] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [status, setStatus] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const q = useDebounced(text.trim(), 250);
  const ready = q.length >= 2 || /^#?\d+$/.test(q);
  const search = useQuery({...searchQuery(workspaceId, q), enabled: ready});
  const results = useMemo(() => (search.data?.cards ?? []).filter(c => c.boardId === boardId && c.id !== cardId && !c.archived && !taken.has(c.id)), [search.data, boardId, cardId, taken]);
  const pick = async (otherId: number, title: string) => {
    if (pending !== null) return;
    setPending(otherId);
    setStatus('');
    try {
      await onPick(otherId);
      toast.success(t('subcards.linked', {title}));
      setText('');
      setStatus(t('subcards.linked', {title}));
    } catch (error) {
      setStatus(errorMessage(error));
    } finally {
      setPending(null);
    }
  };
  return (
    <div className="cd-link-picker" id="cd-subcard-picker">
      <Field id={`${id}-q`} label={t('subcards.search')} hint={t('subcards.searchHint')}>
        <input
          ref={input}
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
      {ready && search.data && results.length === 0 && <p className="cd-none">{t('subcards.searchEmpty')}</p>}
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
                  {card.laneName}
                </span>
              </span>
              <Button size="sm" variant="secondary" pending={pending === card.id} pendingLabel={t('common.saving')} disabled={pending !== null && pending !== card.id} aria-label={t('subcards.pick', {title: card.title})} onClick={() => void pick(card.id, card.title)}>
                {t('subcards.pickShort')}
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

/**
 * "Convert to sub-card" for a checklist item of card `cardId`: offered while the card is not itself a sub-card (the
 * panel's read, shared with the section above). The item leaves the checklist and a card with its text is made at the
 * bottom of this card's list; no Undo (cards are archived, never deleted: sub-cards.md), the toast opens the new card.
 */
export function useConvertToSubCard(cardId: number) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const data = useQuery(subCardsQuery(cardId)).data;
  const canConvert = data !== undefined && data.parent === null && data.subCards.length < data.max;
  const convert = async (itemId: number) => {
    const res = await tracked(() => call<{subCard: SubCardT}>('POST', `/checklist-items/${itemId}/to-sub-card`, {}));
    const boardId = qc.getQueryData<DetailT>(['card', cardId])?.card.boardId;
    await Promise.all([qc.invalidateQueries({queryKey: ['card', cardId], exact: true}), qc.invalidateQueries({queryKey: ['card-activity', cardId]}), boardId ? refreshAfter(qc, cardId, boardId) : null]);
    const made = res.subCard;
    toast.success(t('subcards.converted', {title: made.title}), {
      action: boardId ? {label: t('subcards.open'), onSelect: () => void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(boardId), cardId: String(made.id)}})} : undefined,
    });
  };
  return {canConvert, convert};
}
