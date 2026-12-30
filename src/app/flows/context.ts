import {useInfiniteQuery} from '@tanstack/react-query';
import {useEffect, useMemo} from 'react';

import {useI18n} from '../../i18n';
import type {LaneT} from '../api';
import {membersListQuery} from '../members/queries';
import type {FlowFieldT, FlowsAnswer} from './logic';
import type {Names} from './summary';

export type Option = {value: string; label: string};
export type FlowContext = {
  workspaceId: number;
  boardId: number;
  lanes: Option[];
  labels: Option[];
  people: Option[];
  peopleLoading: boolean;
  /** Fields a flow can set (text, number, checkbox, dropdown). */
  fields: FlowFieldT[];
  names: Names;
};

/**
 * The pick lists for the editor and the names for the list: open lanes of this board, the board's labels and settable
 * fields (they come with the flows answer; before it arrives, labels seen on the cards), workspace members (all pages).
 */
export function useFlowContext(workspaceId: number, boardId: number, lanes: LaneT[], answer: FlowsAnswer | undefined, enabled: boolean): FlowContext {
  const {t, locale} = useI18n();
  const members = useInfiniteQuery({...membersListQuery(workspaceId), enabled});
  const {hasNextPage, isFetchingNextPage, fetchNextPage} = members;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [enabled, hasNextPage, isFetchingNextPage, fetchNextPage]);

  return useMemo(() => {
    const laneList = lanes.filter(l => !l.archived).map(l => ({value: String(l.id), label: l.name}));
    const labelMap = new Map<number, string>();
    if (answer?.labels) for (const label of answer.labels) labelMap.set(label.id, label.name);
    else for (const lane of lanes) for (const card of lane.cards) for (const label of card.labels ?? []) labelMap.set(label.id, label.name);
    const labelList = [...labelMap].map(([id, name]) => ({value: String(id), label: name || t('flows.unnamedLabel')})).sort((a, b) => a.label.localeCompare(b.label));
    const people = (members.data?.pages.flatMap(p => p.items) ?? []).map(m => ({value: String(m.userId), label: m.name || t('flows.unnamed')}));
    const fields = answer?.fields ?? [];
    const find = (list: Option[], id: number) => list.find(o => o.value === String(id))?.label ?? t('flows.missing');
    return {
      workspaceId,
      boardId,
      lanes: laneList,
      labels: labelList,
      people,
      peopleLoading: members.isPending || members.isFetchingNextPage,
      fields,
      names: {
        lane: id => find(laneList, id),
        label: id => find(labelList, id),
        user: id => find(people, id),
        field: id => fields.find(f => f.id === id)?.name ?? t('flows.missing'),
        weekday: day => weekdayName(locale, day),
      },
    };
  }, [workspaceId, boardId, lanes, answer, members.data, members.isPending, members.isFetchingNextPage, t, locale]);
}

/** A weekday's name in the visitor's language: 1 = Monday … 7 = Sunday (2024-01-01 was a Monday). */
export function weekdayName(locale: string, day: number): string {
  try {
    return new Intl.DateTimeFormat(locale, {weekday: 'long', timeZone: 'UTC'}).format(new Date(Date.UTC(2024, 0, day)));
  } catch {
    return String(day);
  }
}
