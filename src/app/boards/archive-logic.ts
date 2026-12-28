import {fold} from './filter-logic';

/** Pure logic of the archive panel: no React, no network (tests/archive-logic.test.ts). */

export type WhenGroup = 'today' | 'week' | 'earlier';
export const WHEN_GROUPS: WhenGroup[] = ['today', 'week', 'earlier'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** When it was archived, on the viewer's calendar: today, within the last 7 days, or earlier (also when unknown). */
export function whenGroup(archivedAt: string | null, now: Date = new Date()): WhenGroup {
  const at = archivedAt ? new Date(archivedAt) : null;
  if (!at || Number.isNaN(at.getTime())) return 'earlier';
  const sameDay = at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
  if (sameDay) return 'today';
  return now.getTime() - at.getTime() < 7 * DAY_MS ? 'week' : 'earlier';
}

/** Items in their groups, in the order given (newest first from the server); empty groups are left out. */
export function groupByWhen<T extends {archivedAt: string | null}>(items: T[], now: Date = new Date()): {group: WhenGroup; items: T[]}[] {
  const by = new Map<WhenGroup, T[]>();
  for (const item of items) {
    const g = whenGroup(item.archivedAt, now);
    const list = by.get(g);
    if (list) list.push(item);
    else by.set(g, [item]);
  }
  return WHEN_GROUPS.filter(g => by.has(g)).map(g => ({group: g, items: by.get(g)!}));
}

/** The search box: every word must appear in the text, case and accents ignored ("cafe" finds "Café"). */
export function matchesSearch(text: string, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fold(text);
  return words.every(w => hay.includes(w));
}

/** A tab's count: what is loaded, with "+" while older pages are still on the server. */
export const countLabel = (loaded: number, more: boolean): string => `${loaded}${more ? '+' : ''}`;
