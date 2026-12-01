import {queryOptions} from '@tanstack/react-query';

import {call} from '../api';

export type DayGroup = 'overdue' | 'today' | 'next7' | 'later' | 'none';
export type DayCard = {
  id: number;
  number?: number | null;
  title: string;
  priority: string;
  dueDate: string | null;
  /** FE-2: the exact due instant when the card has a due time (the server groups by it; the page moves it to
   * Overdue once it passes while open). */
  dueAt?: string | null;
  group: DayGroup;
  workspaceId: number;
  workspaceName: string;
  boardId: number;
  boardName: string;
  laneName: string;
  /** Done cards stay in the list (ticked, with Archive) until archived; the server sorts them last. */
  completed: boolean;
};
export type MyDayData = {today: string; truncated: boolean; items: DayCard[]};

/** `today` is the visitor's own calendar day (the server only groups by it). */
export const myDayQuery = (today: string) =>
  queryOptions({
    queryKey: ['my-day', today],
    queryFn: () => call<MyDayData>('GET', `/my-day?today=${today}`),
    staleTime: 30_000,
  });

/**
 * The group a card shows in NOW: the server's, except that an open card whose due TIME has passed is Overdue (the page
 * can stay open for hours between reads), and one the server called overdue whose due time has not come yet (clock
 * skew) shows under Today when it is due today.
 */
export function shownGroup(card: Pick<DayCard, 'group' | 'dueDate' | 'dueAt' | 'completed'>, today: string, now: Date = new Date()): DayGroup {
  const at = card.dueAt ? Date.parse(card.dueAt) : NaN;
  if (card.completed || Number.isNaN(at)) return card.group;
  if (now.getTime() > at) return 'overdue';
  if (card.group === 'overdue' && card.dueDate === today) return 'today';
  return card.group;
}
