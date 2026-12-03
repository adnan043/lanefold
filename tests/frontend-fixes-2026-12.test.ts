import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {ApiError} from '../src/app/api';
import {dueDayOf, dueLabel, instantAt, isDueSoon, minutesOf, timeExists} from '../src/app/due';
import {fetchMyDay, type MyDayData} from '../src/app/my-day/queries';
import {formatDate, formatDay} from '../src/i18n/format';
import {blurIsIntoSubmit} from '../src/portal/ui/form';

/** Runs with the process clock in `zone` (Node reads TZ again when it changes). */
let savedTz: string | undefined;
const inZone = (zone: string) => {
  process.env.TZ = zone;
};
beforeEach(() => {
  savedTz = process.env.TZ;
});
afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

// FE-1: a card with a due TIME showed the setter's day on the board face and chip, but the viewer's day in the Dates
// popover and My Day. Card 59 of the audit: set in UTC to Dec 4, 12:30 AM.
describe('dueLabel / dueDayOf / isDueSoon (FE-1)', () => {
  const card = {dueDate: '2026-12-04', dueAt: '2026-12-04T00:30:00Z', completed: false};
  const fmt = (timeZone: string) => ({
    formatDay: (iso: string, o?: Intl.DateTimeFormatOptions) => formatDay({locale: 'en', timezone: timeZone}, iso, o),
    formatDate: (v: Date | string | number, o?: Intl.DateTimeFormatOptions) => formatDate({locale: 'en', timezone: timeZone}, v, o),
  });

  it('in Los Angeles the face, chip and My Day all say Dec 3, 4:30 PM (the popover day)', () => {
    inZone('America/Los_Angeles');
    expect(dueDayOf(card)).toBe('2026-12-03');
    expect(dueLabel(card, fmt('America/Los_Angeles'))).toBe('Dec 3, 4:30 PM');
  });

  it('in UTC it is Dec 4, 12:30 AM; in Auckland Dec 4, 1:30 PM', () => {
    inZone('UTC');
    expect(dueDayOf(card)).toBe('2026-12-04');
    expect(dueLabel(card, fmt('UTC'))).toBe('Dec 4, 12:30 AM');
    inZone('Pacific/Auckland');
    expect(dueLabel(card, fmt('Pacific/Auckland'))).toBe('Dec 4, 1:30 PM');
  });

  it('a date-only card keeps its calendar day in every zone', () => {
    const dateOnly = {dueDate: '2026-12-04', dueAt: null};
    for (const zone of ['America/Los_Angeles', 'UTC', 'Pacific/Auckland']) {
      inZone(zone);
      expect(dueDayOf(dateOnly)).toBe('2026-12-04');
      expect(dueLabel(dateOnly, fmt(zone))).toBe('Dec 4, 2026');
    }
    expect(dueLabel({dueDate: null}, fmt('UTC'))).toBe('');
  });

  it('"Due soon" follows the instant: in LA on Dec 3 at 7:30 AM the card (due 4:30 PM) is due soon', () => {
    inZone('America/Los_Angeles');
    expect(isDueSoon(card, new Date('2026-12-03T15:30:00Z'))).toBe(true);
    // passed: overdue, not soon; done: neither
    expect(isDueSoon(card, new Date('2026-12-04T01:00:00Z'))).toBe(false);
    expect(isDueSoon({...card, completed: true}, new Date('2026-12-03T15:30:00Z'))).toBe(false);
    // a week before: not soon
    expect(isDueSoon(card, new Date('2026-11-26T15:30:00Z'))).toBe(false);
  });
});

// FE-14: a due time inside the DST gap was moved an hour on without a word.
describe('timeExists (FE-14)', () => {
  it('2:30 AM on 2027-03-14 does not exist in Los Angeles; 1:30 and 3:30 do', () => {
    inZone('America/Los_Angeles');
    expect(timeExists('2027-03-14', 150)).toBe(false);
    expect(minutesOf(instantAt('2027-03-14', 150))).toBe(210); // what the browser silently made of it
    expect(timeExists('2027-03-14', 90)).toBe(true);
    expect(timeExists('2027-03-14', 210)).toBe(true);
    expect(timeExists('2027-03-15', 150)).toBe(true);
  });
  it('the repeated hour in autumn exists, and UTC has no gap', () => {
    inZone('America/Los_Angeles');
    expect(timeExists('2027-11-07', 90)).toBe(true);
    inZone('UTC');
    expect(timeExists('2027-03-14', 150)).toBe(true);
  });
});

// FE-7: a device clock more than two days off made My Day a dead end ("Some details need fixing", Try again forever).
describe('fetchMyDay (FE-7)', () => {
  const data: MyDayData = {today: '2026-12-03', truncated: false, items: []};

  it('asks for the visitor\'s day', async () => {
    const paths: string[] = [];
    const result = await fetchMyDay('2026-12-03', async path => (paths.push(path), data));
    expect(paths).toEqual(['/my-day?today=2026-12-03']);
    expect(result.clockOff).toBeUndefined();
  });

  it('falls back to the server\'s day when the server refuses `today`, and says so', async () => {
    const paths: string[] = [];
    const result = await fetchMyDay('2027-01-15', async path => {
      paths.push(path);
      if (path.includes('today=')) throw new ApiError('Use a date like 2026-05-01.', 422, 'validation_failed', {today: 'Use a date like 2026-05-01.'});
      return data;
    });
    expect(paths).toEqual(['/my-day?today=2027-01-15', '/my-day']);
    expect(result).toEqual({...data, clockOff: true});
  });

  it('other errors still fail (the screen shows them with Try again)', async () => {
    const boom = new ApiError('down', 503, 'unavailable');
    await expect(fetchMyDay('2026-12-03', async () => Promise.reject(boom))).rejects.toBe(boom);
    const otherField = new ApiError('bad', 422, 'validation_failed', {other: 'x'});
    await expect(fetchMyDay('2026-12-03', async () => Promise.reject(otherField))).rejects.toBe(otherField);
  });
});

// FE-9: the error shown on blur pushed the Save button down mid-click, so the click was lost and focus stayed on it.
describe('blurIsIntoSubmit (FE-9)', () => {
  const form = {};
  const input = {form};
  it('is true only when focus moves to a submit button of the same form', () => {
    expect(blurIsIntoSubmit({relatedTarget: {type: 'submit', form}, currentTarget: input})).toBe(true);
    expect(blurIsIntoSubmit({relatedTarget: {type: 'button', form}, currentTarget: input})).toBe(false);
    expect(blurIsIntoSubmit({relatedTarget: {type: 'submit', form: {}}, currentTarget: input})).toBe(false);
    expect(blurIsIntoSubmit({relatedTarget: {type: 'submit', form: null}, currentTarget: {form: null}})).toBe(false);
    expect(blurIsIntoSubmit({relatedTarget: null, currentTarget: input})).toBe(false);
    expect(blurIsIntoSubmit(undefined)).toBe(false);
  });
});
