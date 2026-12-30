import type {Prisma} from '../../generated/prisma/client';
import type {Conditions} from './config';

/**
 * Flow conditions, PURE (flows-expansion.md "Conditions"): does one card match all of a flow's conditions? The engine
 * reads the facts of a whole batch of cards in one query (`cardFacts` in engine.ts) and calls this per card.
 * "Today" is the UTC day, as the daily due-date flows count it.
 */

export type CardFacts = {
  id: number;
  priority: string;
  /** The due DAY (a `date` column: midnight UTC). */
  dueDate: Date | null;
  completedAt: Date | null;
  labelIds: readonly number[];
  userIds: readonly number[];
};

export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
/** The calendar day (`YYYY-MM-DD`) at `now` in an IANA time zone; an unknown zone reads as UTC. */
export function dayInZone(now: Date, timeZone: string | null | undefined): string {
  if (!timeZone || timeZone === 'UTC') return dayOf(now);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(now);
    const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
    const day = `${get('year')}-${get('month')}-${get('day')}`;
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : dayOf(now);
  } catch {
    return dayOf(now);
  }
}

export const plusDays = (day: string, n: number) => dayOf(new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86_400_000));

export function matches(conditions: Conditions, card: CardFacts, today: string): boolean {
  for (const c of conditions) {
    switch (c.type) {
      case 'label':
        if (card.labelIds.includes(c.labelId) !== c.has) return false;
        break;
      case 'member': {
        const assigned = c.userId === null ? card.userIds.length > 0 : card.userIds.includes(c.userId);
        if (assigned !== c.has) return false;
        break;
      }
      case 'priority':
        if ((card.priority === c.priority) !== c.is) return false;
        break;
      case 'due': {
        const due = card.dueDate ? dayOf(card.dueDate) : null;
        if (c.when === 'none' && due !== null) return false;
        if (c.when === 'overdue' && (due === null || due >= today || card.completedAt !== null)) return false;
        if (c.when === 'within' && (due === null || due < today || due > plusDays(today, c.days ?? 0))) return false;
        break;
      }
      case 'done':
        if ((card.completedAt !== null) !== c.done) return false;
        break;
    }
  }
  return true;
}

const dayDate = (day: string) => new Date(`${day}T00:00:00.000Z`);

/**
 * The same conditions as a Prisma `where` on cards (the board button's count: one SQL statement, no card facts read).
 * Must give the same answer as `matches` (tests/integration/flows-expansion.test.ts checks a press against it).
 */
export function conditionsWhere(conditions: Conditions, today: string): Prisma.CardWhereInput[] {
  return conditions.map((c): Prisma.CardWhereInput => {
    switch (c.type) {
      case 'label':
        return {labels: c.has ? {some: {labelId: c.labelId}} : {none: {labelId: c.labelId}}};
      case 'member': {
        const who = c.userId === null ? {} : {userId: c.userId};
        return {members: c.has ? {some: who} : {none: who}};
      }
      case 'priority':
        return c.is ? {priority: c.priority} : {NOT: {priority: c.priority}};
      case 'due':
        if (c.when === 'none') return {dueDate: null};
        if (c.when === 'overdue') return {dueDate: {lt: dayDate(today)}, completedAt: null};
        return {dueDate: {gte: dayDate(today), lte: dayDate(plusDays(today, c.days ?? 0))}};
      case 'done':
        return {completedAt: c.done ? {not: null} : null};
    }
  });
}
