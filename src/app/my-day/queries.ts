import {queryOptions} from '@tanstack/react-query';

import {ApiError, call} from '../api';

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
export type MyDayData = {
  today: string;
  truncated: boolean;
  items: DayCard[];
  /** FE-7: the device's day was too far from the server's, so the list is grouped by the server's day instead. */
  clockOff?: boolean;
};

type Get = (path: string) => Promise<MyDayData>;
const getJson: Get = path => call<MyDayData>('GET', path);

/** The server refused `today` because it is more than about two days from its own clock (a wrong device clock). */
const isClockRefusal = (error: unknown) => error instanceof ApiError && error.status === 422 && 'today' in error.fields;

/**
 * My Day for the visitor's own calendar day. A device clock days off makes the server refuse that day; then it asks
 * again without one (the server's day) and says so, instead of an error that "Try again" can never clear.
 */
export async function fetchMyDay(today: string, read: Get = getJson): Promise<MyDayData> {
  try {
    return await read(`/my-day?today=${today}`);
  } catch (error) {
    if (!isClockRefusal(error)) throw error;
    return {...(await read('/my-day')), clockOff: true};
  }
}

/** `today` is the visitor's own calendar day (the server only groups by it). */
export const myDayQuery = (today: string) =>
  queryOptions({
    queryKey: ['my-day', today],
    queryFn: () => fetchMyDay(today),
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
