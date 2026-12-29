import {describe, expect, it} from 'vitest';

import {buildCalendar, escapeText, foldLine, type FeedEvent} from '../src/server/ical';
import {FEED_FILE, feedUrl} from '../src/server/routes/calendar-feed';
import {redactPath} from '../src/server/app';

/** Roadmap item 13 (docs/product/features/ical-feed.md): the iCalendar text builder (RFC 5545). */

const octets = (s: string) => new TextEncoder().encode(s).length;
const updated = new Date('2027-01-04T09:15:30.123Z');
const event = (over: Partial<FeedEvent> = {}): FeedEvent => ({
  uid: 'card-7@lanefold.example',
  title: 'Ship the release',
  location: 'Roadmap › Doing',
  url: 'https://lanefold.example/app/b/3/c/7',
  dueDate: '2027-01-05',
  dueAt: null,
  updatedAt: updated,
  completed: false,
  ...over,
});
const lines = (ics: string) => ics.split('\r\n');
/** The content lines with folding undone (RFC 5545 §3.1). */
const unfolded = (ics: string) => ics.replace(/\r\n /g, '').split('\r\n');

describe('escapeText', () => {
  it('escapes backslash, semicolon, comma and every newline form', () => {
    expect(escapeText('a\\b;c,d')).toBe('a\\\\b\\;c\\,d');
    expect(escapeText('one\r\ntwo\nthree\rfour')).toBe('one\\ntwo\\nthree\\nfour');
  });
  it('drops control characters other than tab, and keeps unicode', () => {
    expect(escapeText('bell\u0007 nul\u0000 tab\tok ✓ 日本 😀')).toBe('bell nul tab\tok ✓ 日本 😀');
  });
  it('a colon needs no escape in TEXT', () => {
    expect(escapeText('Time: 5pm')).toBe('Time: 5pm');
  });
});

describe('foldLine', () => {
  it('leaves a line of 75 octets alone', () => {
    const line = 'X'.repeat(75);
    expect(foldLine(line)).toBe(line);
  });
  it('folds longer lines at 75 octets with CRLF and one space', () => {
    const folded = foldLine('SUMMARY:' + 'a'.repeat(200));
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(2);
    expect(octets(parts[0]!)).toBe(75);
    for (const p of parts.slice(1)) {
      expect(p.startsWith(' ')).toBe(true);
      expect(octets(p)).toBeLessThanOrEqual(75);
    }
    expect(folded.replace(/\r\n /g, '')).toBe('SUMMARY:' + 'a'.repeat(200));
  });
  it('never splits a multi-byte character (3-byte CJK, 4-byte emoji, 2-byte accents)', () => {
    for (const ch of ['日', '😀', 'é', '›']) {
      const text = 'SUMMARY:' + ch.repeat(80);
      const folded = foldLine(text);
      const parts = folded.split('\r\n');
      for (const p of parts) {
        expect(octets(p)).toBeLessThanOrEqual(75);
        // Each part decodes to whole characters: re-encoding gives the same length (no U+FFFD from a cut sequence).
        expect(p.includes('\uFFFD')).toBe(false);
        expect([...p.trimStart()].every(c => c === ch || 'SUMMARY:'.includes(c))).toBe(true);
      }
      expect(folded.replace(/\r\n /g, '')).toBe(text);
    }
  });
});

describe('buildCalendar', () => {
  it('a calendar with CRLF line ends, the required properties, and a final CRLF', () => {
    const ics = buildCalendar({name: 'Lanefold: my cards', events: []});
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/); // no bare CR or LF anywhere
    expect(lines(ics).slice(0, -1)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Lanefold//Calendar feed//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'NAME:Lanefold: my cards',
      'X-WR-CALNAME:Lanefold: my cards',
      'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
      'X-PUBLISHED-TTL:PT1H',
      'END:VCALENDAR',
    ]);
  });

  it('a card without a due time is an all-day event on its due date', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event()]}));
    expect(body).toContain('DTSTART;VALUE=DATE:20270105');
    expect(body).toContain('DTEND;VALUE=DATE:20270106');
    expect(body.some(l => l.startsWith('DTSTART:'))).toBe(false);
  });

  it('an all-day event at the end of a month and a year rolls over correctly', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event({dueDate: '2027-12-31'}), event({uid: 'card-8@h', dueDate: '2028-02-28'})]}));
    expect(body).toContain('DTEND;VALUE=DATE:20280101');
    expect(body).toContain('DTEND;VALUE=DATE:20280229'); // 2028 is a leap year
  });

  it('a card with a due time is a 30-minute event at that instant, in UTC', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event({dueAt: new Date('2027-01-05T23:45:00.000Z')})]}));
    expect(body).toContain('DTSTART:20270105T234500Z');
    expect(body).toContain('DTEND:20270106T001500Z');
    expect(body.some(l => l.startsWith('DTSTART;VALUE=DATE'))).toBe(false);
  });

  it('one VEVENT per card with a stable UID, stamps from the card, its link, and the board and list', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event()]}));
    const start = body.indexOf('BEGIN:VEVENT');
    const end = body.indexOf('END:VEVENT');
    expect(start).toBeGreaterThan(0);
    const ev = body.slice(start, end + 1);
    expect(ev).toContain('UID:card-7@lanefold.example');
    expect(ev).toContain('DTSTAMP:20270104T091530Z');
    expect(ev).toContain('LAST-MODIFIED:20270104T091530Z');
    expect(ev).toContain('SUMMARY:Ship the release');
    expect(ev).toContain('DESCRIPTION:Roadmap › Doing\\nhttps://lanefold.example/app/b/3/c/7');
    expect(ev).toContain('URL:https://lanefold.example/app/b/3/c/7');
    expect(ev).toContain('TRANSP:TRANSPARENT');
    expect(ev.some(l => l.startsWith('STATUS:'))).toBe(false); // open card
  });

  it('a done card is marked with a check in its title', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event({completed: true})]}));
    expect(body).toContain('SUMMARY:✓ Ship the release');
  });

  it('escapes titles and names, and a long title is folded but unfolds to the same text', () => {
    const title = 'Fix: login, signup; and\nthe \\ path ' + '日本語'.repeat(20);
    const ics = buildCalendar({name: 'x', events: [event({title, location: 'A, B › C; D'})]});
    for (const l of lines(ics)) expect(octets(l)).toBeLessThanOrEqual(75);
    const body = unfolded(ics);
    // A title is one line: a newline in it becomes a space; the rest is escaped.
    expect(body).toContain(`SUMMARY:Fix: login\\, signup\\; and the \\\\ path ${'日本語'.repeat(20)}`);
    expect(body).toContain('DESCRIPTION:A\\, B › C\\; D\\nhttps://lanefold.example/app/b/3/c/7');
  });

  it('an empty title still gives a SUMMARY', () => {
    const body = unfolded(buildCalendar({name: 'x', events: [event({title: '   '})]}));
    expect(body.find(l => l.startsWith('SUMMARY:'))).toBe('SUMMARY:Untitled card');
  });
});

describe('the feed link', () => {
  it('names a 43-character token followed by .ics, nothing else', () => {
    const token = 'A'.repeat(21) + '_-' + 'b'.repeat(20);
    expect(FEED_FILE.exec(`${token}.ics`)?.[1]).toBe(token);
    expect(FEED_FILE.test(token)).toBe(false);
    expect(FEED_FILE.test(`${token}x.ics`)).toBe(false);
    expect(FEED_FILE.test(`${token}.ICS`)).toBe(false);
    expect(FEED_FILE.test(`${'A'.repeat(42)}=.ics`)).toBe(false);
    expect(feedUrl('https://lanefold.example/', token)).toBe(`https://lanefold.example/site-api/calendar/${token}.ics`);
  });

  it('is never written to a log line: the request path redacts it, digits or not', () => {
    const plain = 'A'.repeat(43);
    expect(redactPath(`/site-api/calendar/${plain}.ics`)).toBe('/site-api/calendar/:token');
    expect(redactPath(`/site-api/calendar/${'a1'.repeat(21)}b.ics`)).toBe('/site-api/calendar/:token');
  });
});
