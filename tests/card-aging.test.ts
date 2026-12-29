import {describe, expect, it} from 'vitest';

import {AGE_STEP_DAYS, ageOf, ageStep} from '../src/app/boards/card-aging';
import {COVER_COLORS, isCoverColor} from '../src/lib/card-cover';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-28T12:00:00Z');
const entered = (days: number) => new Date(NOW - days * DAY).toISOString();
const on = {enabled: true, done: false, lastList: false};

describe('ageStep (docs/product/features/card-covers-aging.md)', () => {
  it('steps at 7, 14 and 28 days in the list', () => {
    expect(AGE_STEP_DAYS).toEqual([7, 14, 28]);
    expect(ageStep(entered(0), NOW, on)).toBe(0);
    expect(ageStep(entered(6.99), NOW, on)).toBe(0);
    expect(ageStep(entered(7), NOW, on)).toBe(1);
    expect(ageStep(entered(13.9), NOW, on)).toBe(1);
    expect(ageStep(entered(14), NOW, on)).toBe(2);
    expect(ageStep(entered(27), NOW, on)).toBe(2);
    expect(ageStep(entered(28), NOW, on)).toBe(3);
    expect(ageStep(entered(400), NOW, on)).toBe(3);
  });
  it('never ages when the setting is off, the card is done, or it is in the last list', () => {
    expect(ageStep(entered(30), NOW, {...on, enabled: false})).toBe(0);
    expect(ageStep(entered(30), NOW, {...on, done: true})).toBe(0);
    expect(ageStep(entered(30), NOW, {...on, lastList: true})).toBe(0);
  });
  it('treats a missing, unreadable or future time as 0 days (clock skew)', () => {
    expect(ageStep(undefined, NOW, on)).toBe(0);
    expect(ageStep(null, NOW, on)).toBe(0);
    expect(ageStep('not a date', NOW, on)).toBe(0);
    expect(ageStep(entered(-3), NOW, on)).toBe(0);
  });
});

describe('ageOf: what the badge and screen readers say', () => {
  it('gives whole days and whole weeks', () => {
    expect(ageOf(entered(15.5), NOW, on)).toEqual({step: 2, days: 15, weeks: 2});
    expect(ageOf(entered(29), NOW, on)).toEqual({step: 3, days: 29, weeks: 4});
    expect(ageOf(entered(3), NOW, on)).toEqual({step: 0, days: 3, weeks: 0});
  });
});

describe('cover colours (src/lib/card-cover.ts)', () => {
  it('are the ten agreed names, and only those pass', () => {
    expect([...COVER_COLORS]).toEqual(['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'grey']);
    for (const c of COVER_COLORS) expect(isCoverColor(c)).toBe(true);
    for (const bad of ['', 'Green', 'teal', '#ff0000', null, undefined, 1, {}, 'green ']) expect(isCoverColor(bad)).toBe(false);
  });
  it('fit the database column (VARCHAR(8))', () => {
    for (const c of COVER_COLORS) expect(c.length).toBeLessThanOrEqual(8);
  });
});
