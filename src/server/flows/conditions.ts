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
