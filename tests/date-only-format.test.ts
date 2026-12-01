import {afterEach, describe, expect, it, vi} from 'vitest';
import {isOverdue} from '../src/app/due';
import {formatDate, formatDay} from '../src/i18n/format';

// FE-1: date-only values (due, start, custom dates) always show their own calendar day, whatever the user's zone.
describe('date-only formatting (FE-1)', () => {
  for (const timezone of ['America/Los_Angeles', 'Pacific/Pago_Pago', 'Pacific/Kiritimati', 'UTC']) {
    it(`keeps the calendar day in ${timezone}`, () => {
      const ctx = {locale: 'en-US', timezone};
      expect(formatDate(ctx, '2026-11-30T00:00:00Z', {dateStyle: 'medium', timeZone: 'UTC'})).toBe('Nov 30, 2026');
      expect(formatDay(ctx, '2026-11-30')).toBe('Nov 30, 2026');
      expect(formatDay(ctx, '2026-01-01', {month: 'short', day: 'numeric'})).toBe('Jan 1');
    });
  }

  it('still formats instants in the user zone when the caller names none', () => {
    expect(formatDate({locale: 'en-US', timezone: 'Pacific/Pago_Pago'}, '2026-11-30T00:00:00Z', {dateStyle: 'medium'})).toBe('Nov 29, 2026');
    expect(formatDate({locale: 'en-US', timezone: 'Asia/Dhaka'}, '2026-11-30T00:00:00Z', {dateStyle: 'medium'})).toBe('Nov 30, 2026');
  });

  it('does not share a cached formatter between zones', () => {
    const la = {locale: 'en-US', timezone: 'America/Los_Angeles'};
    expect(formatDate(la, '2026-11-30T03:00:00Z', {dateStyle: 'medium'})).toBe('Nov 29, 2026');
    expect(formatDate(la, '2026-11-30T03:00:00Z', {dateStyle: 'medium', timeZone: 'UTC'})).toBe('Nov 30, 2026');
  });

  it('rejects a value that is not a plain date', () => {
    expect(formatDay({locale: 'en', timezone: 'UTC'}, 'nope')).toBe('');
  });
});

// FE-2: a card with a due time is overdue only once that instant has passed, in any zone.
describe('isOverdue (FE-2)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('uses dueAt, not the local calendar day, in UTC+14', () => {
    vi.stubEnv('TZ', 'Pacific/Kiritimati');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T11:06:00Z')); // Dec 1, 01:06 local
    const card = {dueDate: '2026-11-30', dueAt: '2026-11-30T23:30:00Z', completed: false};
    expect(isOverdue(card)).toBe(false);
    vi.setSystemTime(new Date('2026-11-30T23:31:00Z'));
    expect(isOverdue(card)).toBe(true);
    expect(isOverdue({...card, completed: true})).toBe(false);
  });

  it('a date-only card is overdue from the next calendar day', () => {
    const card = {dueDate: '2026-11-30', completed: false};
    expect(isOverdue(card, new Date(2026, 10, 30, 23, 59))).toBe(false);
    expect(isOverdue(card, new Date(2026, 11, 1, 0, 1))).toBe(true);
    expect(isOverdue({dueDate: null}, new Date())).toBe(false);
  });
});
