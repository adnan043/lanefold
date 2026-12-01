import {todayISO} from '../portal/ui/date';

/** What the overdue rule reads from a card (board card, card detail or checklist item). */
export type DueLike = {dueDate: string | null; dueAt?: string | null; completed?: boolean};

/**
 * Is it overdue NOW? A card with a due TIME (`dueAt`, an instant) is overdue once that instant
 * has passed, in every time zone; a date-only card is overdue from the day after its due day,
 * in the viewer's own calendar. Done cards are never overdue.
 */
export function isOverdue(due: DueLike, now: Date = new Date()): boolean {
  if (due.completed || !due.dueDate) return false;
  if (due.dueAt) {
    const at = Date.parse(due.dueAt);
    if (!Number.isNaN(at)) return now.getTime() > at;
  }
  return due.dueDate < todayISO(now);
}
