/**
 * The iCalendar text of a calendar feed (RFC 5545), roadmap item 13 (docs/product/features/ical-feed.md). Pure: no
 * database, no clock, no secrets; the route (routes/calendar-feed.ts) reads the cards and hands them in.
 *
 * Every TEXT value is escaped (`escapeText`), every content line folded at 75 octets without cutting a multi-byte
 * character (`foldLine`), and lines end with CRLF. One VEVENT per card: an all-day event on the due date, or a
 * 30-minute event at the due time (an instant, written in UTC). Only what the brief allows reaches the feed: the
 * card's title, its board and list names and its link; never a description, comment, checklist, label or person.
 */

export type FeedEvent = {
  /** Stable per card: `card-<id>@<host>`. */
  uid: string;
  title: string;
  /** "Board › List". */
  location: string;
  /** The card's address in the app. */
  url: string;
  /** The due day, `YYYY-MM-DD` (the card's `due_date`). */
  dueDate: string;
  /** The due instant, when the card has a due time (`due_at`). */
  dueAt: Date | null;
  updatedAt: Date;
  completed: boolean;
};

const CRLF = '\r\n';
const MAX_OCTETS = 75;
const TIMED_MINUTES = 30;
const DONE_MARK = '✓ ';
const UNTITLED = 'Untitled card';

/** TEXT escaping (RFC 5545 §3.3.11): backslash, semicolon, comma, newlines; control characters other than tab dropped. */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n|\r/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '') // eslint-disable-line no-control-regex
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

const encoder = new TextEncoder();

/**
 * Folds one content line (RFC 5545 §3.1): no line longer than 75 octets, each continuation starting with one space.
 * Splits between characters (code points), never inside a UTF-8 sequence.
 */
export function foldLine(line: string): string {
  if (encoder.encode(line).length <= MAX_OCTETS) return line;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const n = encoder.encode(ch).length;
    // A continuation line's leading space counts toward its 75 octets.
    const limit = parts.length === 0 ? MAX_OCTETS : MAX_OCTETS - 1;
    if (size + n > limit) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += n;
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** `YYYYMMDDTHHMMSSZ` (UTC). */
function utcStamp(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** `YYYY-MM-DD` to `YYYYMMDD`, and the day after it (an all-day event's DTEND is exclusive). */
function dayValues(day: string): {start: string; end: string} {
  const d = new Date(`${day}T00:00:00.000Z`);
  const next = new Date(d.getTime() + 86_400_000);
  const value = (x: Date) => `${pad(x.getUTCFullYear(), 4)}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}`;
  return {start: value(d), end: value(next)};
}

function eventLines(e: FeedEvent): string[] {
  const title = e.title.replace(/\s+/g, ' ').trim() || UNTITLED;
  const out = ['BEGIN:VEVENT', `UID:${escapeText(e.uid)}`, `DTSTAMP:${utcStamp(e.updatedAt)}`, `LAST-MODIFIED:${utcStamp(e.updatedAt)}`];
  if (e.dueAt) {
    out.push(`DTSTART:${utcStamp(e.dueAt)}`, `DTEND:${utcStamp(new Date(e.dueAt.getTime() + TIMED_MINUTES * 60_000))}`);
  } else {
    const {start, end} = dayValues(e.dueDate);
    out.push(`DTSTART;VALUE=DATE:${start}`, `DTEND;VALUE=DATE:${end}`);
  }
  out.push(
    `SUMMARY:${escapeText((e.completed ? DONE_MARK : '') + title)}`,
    `DESCRIPTION:${escapeText(`${e.location}\n${e.url}`)}`,
    `URL:${e.url}`,
    // A due date is a reminder, not a meeting: it never marks the person busy.
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
  );
  return out;
}

/** The whole calendar: header, one VEVENT per event (in the order given), CRLF line ends, a final CRLF. */
export function buildCalendar({name, events}: {name: string; events: FeedEvent[]}): string {
  const head = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lanefold//Calendar feed//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `NAME:${escapeText(name)}`,
    `X-WR-CALNAME:${escapeText(name)}`,
    // How often a calendar app should read the feed again (RFC 7986, and the older name Outlook reads).
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  const all = [...head, ...events.flatMap(eventLines), 'END:VCALENDAR'];
  return all.map(foldLine).join(CRLF) + CRLF;
}
