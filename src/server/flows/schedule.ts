import {dayOf} from './conditions';

/**
 * Scheduled flows (A4), PURE: "every week on <day> at <hour>" and "every month on day <1-28> at <hour>", in UTC (the
 * zone of the daily due-date flows). A period is identified by its slot's UTC day, kept in `flows.last_run_on`: the
 * hourly job runs a flow when the latest slot has passed, is less than RUN_WINDOW_MS old, and its day is after
 * `last_run_on` (claimed in one conditional update, so a retried job never runs it twice).
 */

export type Schedule = {every: 'week' | 'month'; day: number; hour: number};

/** A slot is run within this long after its time; a missed one (the job was down for a day) waits for the next. */
export const RUN_WINDOW_MS = 24 * 3_600_000;

/** The latest slot at or before `now`. Week days are ISO: 1 Monday … 7 Sunday. Month days 1 to 28 exist every month. */
export function latestSlot(s: Schedule, now: Date): Date {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  if (s.every === 'month') {
    const here = new Date(Date.UTC(y, m, s.day, s.hour));
    return here.getTime() <= now.getTime() ? here : new Date(Date.UTC(y, m - 1, s.day, s.hour));
  }
  const iso = now.getUTCDay() === 0 ? 7 : now.getUTCDay();
  const back = (iso - s.day + 7) % 7;
  const here = new Date(Date.UTC(y, m, now.getUTCDate() - back, s.hour));
  return here.getTime() <= now.getTime() ? here : new Date(here.getTime() - 7 * 86_400_000);
}

/** The period (its slot's UTC day, `YYYY-MM-DD`) to run now, or null: not yet, already run, or missed. */
export function duePeriod(s: Schedule, now: Date, lastRunOn: Date | null): string | null {
  const slot = latestSlot(s, now);
  if (now.getTime() - slot.getTime() >= RUN_WINDOW_MS) return null;
  const day = dayOf(slot);
  return lastRunOn && dayOf(lastRunOn) >= day ? null : day;
}

/** Stored on save and on switching on: the latest slot's day, so the first run is the NEXT slot, never one already past. */
export const startPeriod = (s: Schedule, now: Date): Date => new Date(`${dayOf(latestSlot(s, now))}T00:00:00.000Z`);

/** The slot after `slot` (one week, or the same day next month). */
export function slotAfter(s: Schedule, slot: Date): Date {
  if (s.every === 'week') return new Date(slot.getTime() + 7 * 86_400_000);
  return new Date(Date.UTC(slot.getUTCFullYear(), slot.getUTCMonth() + 1, s.day, s.hour));
}

/** The first slot strictly after `now`: what `flows.next_run_at` holds for a schedule saved or run at `now`. */
export const nextSlot = (s: Schedule, now: Date): Date => slotAfter(s, latestSlot(s, now));
