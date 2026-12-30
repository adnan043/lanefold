import {useQuery} from '@tanstack/react-query';
import {useParams} from '@tanstack/react-router';

import {useT} from '../../i18n';
import {Icon} from '../../portal/ui';
import type {BoardData, CardT} from '../api';
import {boardQuery} from '../queries';
import {subCardProgress} from './sub-card-logic';

/**
 * Sub-cards on the card face (docs/product/features/sub-cards.md): a parent's "2/5" badge (screen readers: "2 of 5
 * sub-cards done") and a sub-card's parent mark ("Sub-card of <parent title>", or "Sub-card" while the parent is not
 * loaded). Sits in the face's meta row beside the checklist badge.
 */
export function SubCardMeta({card}: {card: CardT}) {
  const t = useT();
  const progress = subCardProgress(card);
  return (
    <>
      {progress && (
        <span className="lf-meta" title={t('subcards.progressLabel', {done: progress.done, total: progress.total})} data-complete={progress.complete ? '' : undefined}>
          <Icon name="rows" size={14} />
          <span aria-hidden="true">
            {progress.done}/{progress.total}
          </span>
          <span className="sr-only">{t('subcards.progressLabel', {done: progress.done, total: progress.total})}</span>
        </span>
      )}
      {card.parentId != null && <ParentMark parentId={card.parentId} />}
    </>
  );
}

/**
 * Card id → title for one board answer, built ONCE per cached object (every sub-card face of that answer shares it;
 * a new answer or delta is a new object, so the map is never stale).
 */
const titles = new WeakMap<BoardData, Map<number, string>>();
export function titlesOf(data: BoardData): Map<number, string> {
  let map = titles.get(data);
  if (!map) {
    map = new Map();
    for (const lane of data.lanes) for (const c of lane.cards) map.set(c.id, c.title);
    titles.set(data, map);
  }
  return map;
}

/** Only sub-cards render this, so only they read the parent's title from the board cache (a string select: no re-render otherwise). */
function ParentMark({parentId}: {parentId: number}) {
  const t = useT();
  const {boardId} = useParams({strict: false}) as {boardId?: string};
  const id = Number(boardId);
  const title = useQuery({
    ...boardQuery(id),
    enabled: Number.isSafeInteger(id) && id > 0,
    select: d => titlesOf(d).get(parentId) ?? '',
  }).data;
  const label = title ? t('subcards.ofTitle', {title}) : t('subcards.isSubCard');
  return (
    <span className="lf-meta" title={label}>
      <Icon name="reply" size={14} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
