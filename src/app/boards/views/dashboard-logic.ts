import {addDays, parseISODate, todayISO} from '../../../portal/ui/date';
import type {CardT, LaneT} from '../../api';
import {dueDayOf, isOverdue} from '../../due';

/** Pure numbers behind the Dashboard view: no React, no network (tests/dashboard-logic.test.ts). */

export const DUE_SOON_DAYS = 7;
/** Cards in "Needs attention" before "Show all"; people in the People table before the rest are left out. */
export const ATTENTION_SHOWN = 5;
export const PEOPLE_SHOWN = 8;

const HEX = /^#[0-9a-fA-F]{6}$/;

export type LaneCount = {laneId: number; name: string; color: string | null; count: number; limit: number | null; over: boolean};
export type PersonRow = {id: number; name: string; open: number; overdue: number; done: number};
export type Tally = {open: number; overdue: number; done: number};
export type AttentionCard = {card: CardT; laneName: string; late: boolean; day: string};
export type DashboardStats = {
  total: number;
  done: number;
  open: number;
  overdue: number;
  dueSoon: number;
  /** Open, due after the next 7 days. */
  dueLater: number;
  /** Open, with no (valid) due date. */
  noDue: number;
  byLane: LaneCount[];
  /** Busiest first (open, then name); a card with several members counts for each of them. */
  people: PersonRow[];
  unassigned: Tally;
  /** Open cards that are late or due within 7 days: late first (most late first), then by due day. */
  attention: AttentionCard[];
  /** Lists holding more cards than their limit (the board's own rule, lane.tsx: cardCount > wipLimit). */
  overLimit: LaneCount[];
};

const validDue = (card: CardT): boolean => !!(card.dueDate && parseISODate(card.dueDate));

/**
 * Counts over the cards the client holds. Archived cards are left out. "Done" is a card marked complete (its tick), not
 * the list it sits in. Overdue, due soon, due later and no due date only count open cards; overdue is the app's one rule
 * (`isOverdue`: a due time that has passed, else a due day before today); due soon is today through the next 7 days,
 * on the viewer's own calendar (`now`).
 */
export function dashboardStats(lanes: LaneT[], now: Date = new Date()): DashboardStats {
  const today = todayISO(now);
  const soonEnd = addDays(today, DUE_SOON_DAYS);
  const people = new Map<number, PersonRow>();
  const unassigned: Tally = {open: 0, overdue: 0, done: 0};
  const byLane: LaneCount[] = [];
  const attention: AttentionCard[] = [];
  let total = 0, done = 0, overdue = 0, dueSoon = 0, dueLater = 0, noDue = 0;

  for (const lane of lanes) {
    const cards = lane.cards.filter(c => !c.archived);
    const limit = lane.wipLimit;
    byLane.push({
      laneId: lane.id,
      name: lane.name,
      color: lane.colorHex && HEX.test(lane.colorHex) ? lane.colorHex : null,
      count: cards.length,
      limit,
      over: limit !== null && lane.cardCount > limit,
    });
    for (const card of cards) {
      total++;
      const late = isOverdue(card, now);
      if (card.completed) done++;
      else if (!validDue(card)) noDue++;
      else {
        const day = dueDayOf(card) ?? card.dueDate!;
        if (late) overdue++;
        else if (day <= soonEnd) dueSoon++;
        else dueLater++;
        if (late || day <= soonEnd) attention.push({card, laneName: lane.name, late, day});
      }
      const members = card.members ?? [];
      const tally = (t: Tally) => {
        if (card.completed) t.done++;
        else {
          t.open++;
          if (late) t.overdue++;
        }
      };
      if (members.length === 0) tally(unassigned);
      for (const m of members) {
        let row = people.get(m.id);
        if (!row) people.set(m.id, (row = {id: m.id, name: m.name, open: 0, overdue: 0, done: 0}));
        tally(row);
      }
    }
  }
  attention.sort((a, b) => Number(b.late) - Number(a.late) || a.day.localeCompare(b.day) || a.card.id - b.card.id);
  const sortedPeople = [...people.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name) || a.id - b.id);
  return {
    total,
    done,
    open: total - done,
    overdue,
    dueSoon,
    dueLater,
    noDue,
    byLane,
    people: sortedPeople,
    unassigned,
    attention,
    overLimit: byLane.filter(l => l.over),
  };
}

/** The share of done cards as a whole percent (0 on an empty board). */
export const donePercent = (s: Pick<DashboardStats, 'done' | 'total'>): number => (s.total > 0 ? Math.round((s.done / s.total) * 100) : 0);

/** Bar length in percent of `max` (at least a sliver for a non-zero value, so it stays visible). */
export const barPct = (value: number, max: number): number => (max <= 0 || value <= 0 ? 0 : Math.max(2, Math.min(100, (value / max) * 100)));
