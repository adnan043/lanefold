import {useCallback, useEffect, useState} from 'react';

import {useT} from '../../i18n';
import type {MessageKey} from '../../i18n/core';
import {Icon, Menu, type MenuItem} from '../../portal/ui';
import {GROUP_BYS, type GroupBy, groupByStorageKey, readGroupChoice, writeGroupChoice} from './swimlane-logic';

/**
 * The board header's "Group by" (docs/product/features/swimlanes.md). Kept apart from the rows (swimlanes.tsx), which
 * load only once a board is grouped.
 */

/** The grouping and the "hide empty rows" switch, kept per user per board on this device (storage can be blocked). */
export function useGroupChoice(userId: number | null, boardId: number) {
  const key = groupByStorageKey(userId, boardId);
  const read = () => {
    try {
      return readGroupChoice(window.localStorage.getItem(key));
    } catch {
      return readGroupChoice(null);
    }
  };
  const [choice, setChoice] = useState(read);
  useEffect(() => setChoice(read()), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useCallback(
    (next: {by: GroupBy; hideEmpty: boolean}) => {
      setChoice(next);
      try {
        window.localStorage.setItem(key, writeGroupChoice(next.by, next.hideEmpty));
      } catch {
        /* private mode: the choice lasts until the page closes */
      }
    },
    [key]
  );
  return [choice, save] as const;
}

/** "Group by" in the board header: a menu of the groupings, and the empty-rows switch while grouped. */
export function GroupByMenu({by, hideEmpty, onChange}: {by: GroupBy; hideEmpty: boolean; onChange: (next: {by: GroupBy; hideEmpty: boolean}) => void}) {
  const t = useT();
  const items: MenuItem[] = GROUP_BYS.map(g => ({label: t(`sw.by.${g}` as MessageKey), checked: by === g, onSelect: () => onChange({by: g, hideEmpty})}));
  if (by !== 'none') {
    items.push('separator', {label: hideEmpty ? t('sw.showEmpty') : t('sw.hideEmpty'), icon: hideEmpty ? 'eye' : 'rows', onSelect: () => onChange({by, hideEmpty: !hideEmpty})});
  }
  return (
    <Menu
      label={t('sw.groupBy')}
      align="end"
      items={items}
      trigger={
        <>
          <Icon name="rows" size={16} />
          <span className="lf-head-label">{by === 'none' ? t('sw.groupBy') : t('sw.groupedBy', {value: t(`sw.by.${by}` as MessageKey)})}</span>
        </>
      }
    />
  );
}
