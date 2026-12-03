import {addDays, todayISO} from '../portal/ui/date';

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

/**
 * The day a card is due on THIS viewer's calendar. With a due TIME it is the instant's day here (the stored `dueDate` is
 * the setter's local day, which can be a day off across time zones); a date-only card keeps its calendar day everywhere.
 */
export function dueDayOf(due: DueLike): string | null {
  if (!due.dueDate) return null;
  if (due.dueAt) {
    const at = new Date(due.dueAt);
    if (!Number.isNaN(at.getTime())) return todayISO(at);
  }
  return due.dueDate;
}

/** Due today or tomorrow on the viewer's calendar, and neither done nor overdue yet. */
export function isDueSoon(due: DueLike, now: Date = new Date()): boolean {
  const day = dueDayOf(due);
  if (!day || due.completed || isOverdue(due, now)) return false;
  return day <= addDays(todayISO(now), 1);
}

/** The formatters `useI18n()` gives (passed in, so this stays a plain function). */
export type DueFormatters = {
  formatDay: (iso: string, options?: Intl.DateTimeFormatOptions) => string;
  formatDate: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) => string;
};
export const DUE_AT_FORMAT: Intl.DateTimeFormatOptions = {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'};

/**
 * The due date in words, the same on the board face, the card's date chip and My Day: a due TIME shows the instant's day
 * and time in the viewer's zone; a date-only card shows its calendar day.
 */
export function dueLabel(due: DueLike, f: DueFormatters): string {
  if (!due.dueDate) return '';
  if (due.dueAt && !Number.isNaN(Date.parse(due.dueAt))) return f.formatDate(due.dueAt, DUE_AT_FORMAT);
  return f.formatDay(due.dueDate);
}

/** Minutes after local midnight of an ISO instant. */
export const minutesOf = (iso: string) => {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
};
/** The instant of a local day (`YYYY-MM-DD`) at a local time (minutes after midnight), as ISO. */
export const instantAt = (day: string, minutes: number) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d, Math.floor(minutes / 60), minutes % 60).toISOString();
};
/**
 * False when that local time does not exist on that day: the clocks jump over it (DST starts, 2:30 AM on a spring-forward
 * day), and the browser would silently move it an hour on (FE-14). The date pickers refuse it with words instead.
 */
export const timeExists = (day: string, minutes: number) => minutesOf(instantAt(day, minutes)) === minutes;
