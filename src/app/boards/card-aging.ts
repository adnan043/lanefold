/**
 * Card aging (docs/product/features/card-covers-aging.md): a card that sits in the same list fades in three steps.
 * Pure, so the rule is tested on its own (tests/card-aging.test.ts). The clock is `laneEnteredAt`, which the
 * database resets on every move and restore (the `cards_lane_entered` trigger).
 */
const DAY = 86_400_000;

/** Days in one list for steps 1, 2 and 3. */
export const AGE_STEP_DAYS = [7, 14, 28] as const;
export type AgeStep = 0 | 1 | 2 | 3;

export type AgeOptions = {
  /** The board's "Card aging" setting. */
  enabled: boolean;
  /** Done cards never age. */
  done: boolean;
  /** Cards in the board's last list (usually Done) never age. */
  lastList: boolean;
};

/** Whole days in the list; 0 for a missing or unreadable time, or one in the future (clock skew). */
function daysIn(enteredAt: string | null | undefined, now: number): number {
  const at = enteredAt ? Date.parse(enteredAt) : NaN;
  if (Number.isNaN(at) || at > now) return 0;
  return Math.floor((now - at) / DAY);
}

/** The step for a card: 0 (fresh) to 3 (28 days or more in its list). */
export function ageStep(enteredAt: string | null | undefined, now: number, opts: AgeOptions): AgeStep {
  if (!opts.enabled || opts.done || opts.lastList) return 0;
  const days = daysIn(enteredAt, now);
  return days >= AGE_STEP_DAYS[2] ? 3 : days >= AGE_STEP_DAYS[1] ? 2 : days >= AGE_STEP_DAYS[0] ? 1 : 0;
}

/** The step, and what the badge ("2w") and screen readers ("In this list for 15 days") say. */
export function ageOf(enteredAt: string | null | undefined, now: number, opts: AgeOptions): {step: AgeStep; days: number; weeks: number} {
  const days = daysIn(enteredAt, now);
  return {step: ageStep(enteredAt, now, opts), days, weeks: Math.floor(days / 7)};
}
