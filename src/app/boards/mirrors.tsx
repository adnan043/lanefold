import {useQueryClient} from '@tanstack/react-query';
import {createContext, memo, type ReactNode, useContext, useMemo, useRef} from 'react';

import {useI18n, useT} from '../../i18n';
import {Icon, Menu, type MenuItem, useToast} from '../../portal/ui';
import {call, type BoardData, type CardT, type MirrorT} from '../api';
import {useNavigate} from '../nav';
import {loadStyles} from '../styles';
import {CardFace, coverAttrs} from './card';
import {dropMirror, mirrorsByLane, mirrorsShown, placeMirror, stepBody} from './mirror-logic';
import mirrorsCss from './mirrors.css?url';

void loadStyles(mirrorsCss);

/**
 * Mirrors on the Board view (docs/product/features/card-links.md): another board's card shown in one of this board's
 * lists, under the list's own cards. Its face is the source card's (live title, labels, dates, members, cover), with a
 * mirror mark; opening it opens the source card on its own board. People who can write to this board move it (up,
 * down, to another list) or remove it from its menu: only the mirror moves, never the card. A card the viewer can't
 * open shows as "A card you can't open", with nothing of it. No drag and drop for mirrors in this version.
 */

type Api = {
  byLane: Map<number, MirrorT[]>;
  lanes: {id: number; name: string}[];
  canWrite: boolean;
  open: (mirror: MirrorT) => void;
  move: (mirror: MirrorT, body: {laneId: number; afterId?: number | null}) => void;
  remove: (mirror: MirrorT) => void;
};

const MirrorsContext = createContext<Api | null>(null);

/** The board screen's mirror state and writes, for every list below (no prop threading through lists and swimlanes). */
export function MirrorsHost({boardId, data, children}: {boardId: number; data: BoardData; children: ReactNode}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const latest = useRef({t, toast, errorMessage});
  latest.current = {t, toast, errorMessage};
  const key = useMemo(() => ['board', boardId] as const, [boardId]);
  const canWrite = data.board.canWrite && !data.board.archived;
  const lanes = useMemo(() => data.lanes.filter(l => l.id > 0).map(l => ({id: l.id, name: l.name})), [data.lanes]);
  const byLane = useMemo(() => mirrorsByLane(data.mirrors), [data.mirrors]);
  const value = useMemo<Api>(() => {
    const patch = (fn: (mirrors: MirrorT[] | undefined) => MirrorT[] | undefined) =>
      queryClient.setQueryData<BoardData>(key, d => (d ? {...d, mirrors: fn(d.mirrors)} : d));
    const fail = (error: unknown) => {
      latest.current.toast.danger(latest.current.errorMessage(error));
      void queryClient.invalidateQueries({queryKey: key});
    };
    return {
      byLane,
      lanes,
      canWrite,
      open: mirror => {
        if (mirror.source) void navigate({to: '/b/$boardId/c/$cardId', params: {boardId: String(mirror.source.boardId), cardId: String(mirror.source.cardId)}});
      },
      move: (mirror, body) =>
        void call<{laneId: number; position: string | null}>('POST', `/mirrors/${mirror.id}/move`, body).then(res => {
          if (res.position) patch(mirrors => placeMirror(mirrors, mirror.id, res.laneId, res.position!));
        }, fail),
      remove: mirror =>
        void call('DELETE', `/mirrors/${mirror.id}`).then(() => {
          patch(mirrors => dropMirror(mirrors, mirror.id));
          const source = mirror.source;
          // Undo puts it back on this board, in the same list (at its end). A card the viewer can't open has no Undo:
          // the server would refuse it (mirroring needs read on the source).
          const undo = source
            ? () =>
                void call('POST', `/cards/${source.cardId}/mirrors`, {boardId, laneId: mirror.laneId}).then(
                  () => void queryClient.invalidateQueries({queryKey: key}),
                  fail
                )
            : null;
          latest.current.toast.success(latest.current.t('mirror.removed'), undo ? {action: {label: latest.current.t('card.undo'), onSelect: undo}} : undefined);
        }, fail),
    };
  }, [boardId, byLane, lanes, canWrite, navigate, queryClient, key]);
  return <MirrorsContext.Provider value={value}>{children}</MirrorsContext.Provider>;
}

/** True when the list shows mirrors (its "empty" line then stays hidden). */
export function useHasMirrors(laneId: number): boolean {
  return (useContext(MirrorsContext)?.byLane.get(laneId)?.length ?? 0) > 0;
}

/** The mirrors of one list (under the board filter: only those whose card matches). Nothing when it has none. */
export function LaneMirrors({laneId, match}: {laneId: number; match?: ((card: CardT) => boolean) | null}) {
  const t = useT();
  const api = useContext(MirrorsContext);
  const inLane = api?.byLane.get(laneId);
  if (!api || !inLane || inLane.length === 0) return null;
  const shown = mirrorsShown(inLane, match);
  if (shown.length === 0) return null;
  return (
    <ul className="lf-cards lf-mirrors" aria-label={t('mirror.listLabel')}>
      {shown.map(mirror => (
        <MirrorCard key={mirror.id} mirror={mirror} inLane={inLane} api={api} />
      ))}
    </ul>
  );
}

const MirrorCard = memo(function MirrorCard({mirror, inLane, api}: {mirror: MirrorT; inLane: MirrorT[]; api: Api}) {
  const t = useT();
  const source = mirror.source;
  const handlers = useMemo(
    () => ({onEdit: () => api.open(mirror), onArchive: () => undefined}),
    [api, mirror]
  );
  const items: MenuItem[] = [];
  if (source) items.push({label: t('mirror.open'), icon: 'external', onSelect: () => api.open(mirror)});
  if (api.canWrite) {
    const up = stepBody(inLane, mirror.id, 'up');
    const down = stepBody(inLane, mirror.id, 'down');
    items.push(
      {label: t('mirror.moveUp'), icon: 'chevron-up', disabled: !up, onSelect: () => up && api.move(mirror, up)},
      {label: t('mirror.moveDown'), icon: 'chevron-down', disabled: !down, onSelect: () => down && api.move(mirror, down)}
    );
    for (const lane of api.lanes) {
      if (lane.id !== mirror.laneId) items.push({label: t('mirror.moveTo', {list: lane.name}), icon: 'arrow-right', onSelect: () => api.move(mirror, {laneId: lane.id})});
    }
    items.push('separator', {label: t('mirror.remove'), icon: 'trash', danger: true, onSelect: () => api.remove(mirror)});
  }
  const from = source ? t('mirror.from', {board: source.boardName}) : t('cl.cantOpen');
  return (
    <li
      className="lf-card lf-mirror"
      data-mirror-id={mirror.id}
      data-locked={source ? undefined : ''}
      {...(source ? coverAttrs(source.card) : {})}
      onClick={event => {
        // A click anywhere on the face opens the source card, as on a card; its own controls keep their action.
        if (!source || (event.target as HTMLElement).closest('button, a, input, [role="menu"], [role="menuitem"]')) return;
        api.open(mirror);
      }}>
      {/* A locked mirror's face already says "A card you can't open": the mark then stays silent (said once). */}
      <span className="lf-mirror-mark" title={from} aria-hidden={source ? undefined : true}>
        <Icon name={source ? 'layers' : 'lock'} size={12} />
        {source && <span className="sr-only">{from}</span>}
      </span>
      {source ? (
        // The source card's face, read-only here (no tick, no quick menu): its title opens it.
        <CardFace card={source.card} canWrite={false} handlers={handlers} />
      ) : (
        <div className="lf-card-top">
          <span className="lf-card-title lf-mirror-locked">{t('cl.cantOpen')}</span>
        </div>
      )}
      {items.length > 0 && (
        <div className="lf-card-tools">
          <Menu label={t('mirror.menu')} items={items} />
        </div>
      )}
    </li>
  );
});
