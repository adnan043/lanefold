import {describe, expect, it} from 'vitest';

import {parseSearchQuery} from '../src/lib/search-query';
import {afterCursor, decodeCursor, encodeCursor, matchSql, searchConditions, snippetText} from '../src/server/search-sql';

/** The advanced search SQL builder: fixed fragments, values only as parameters, cursors and snippets. */
const ctx = {workspaceId: 7, userId: 3, today: '2026-12-29'};

describe('search SQL: values never become SQL text', () => {
  it('words and operator values travel as parameters', () => {
    const evil = `'; DROP TABLE cards; --`;
    const parsed = parseSearchQuery(`"${evil}" label:"${evil}" board:x%_ member:"${evil}" -${evil.replace(/ /g, '')}`);
    const conds = searchConditions(parsed, ctx);
    const text = conds.map(c => c.sql).join(' ');
    expect(text).not.toContain('DROP');
    const values = conds.flatMap(c => c.values).map(String);
    expect(values.some(v => v.includes('DROP TABLE'))).toBe(true);
    // ILIKE wildcards in a value are escaped.
    expect(values).toContain('%x\\%\\_%');
  });

  it('the match columns carry the term as a parameter too', () => {
    const m = matchSql(parseSearchQuery(`"o'clock meeting"`));
    expect(m.select.sql + m.join.sql).not.toContain("o'clock");
    expect(m.select.values.map(String)).toContain("o'clock meeting");
  });

  it('archived cards are left out unless is:archived is asked for', () => {
    const has = (q: string) => searchConditions(parseSearchQuery(q), ctx).some(c => c.sql.includes('c.archived_at IS NULL AND l.archived_at IS NULL'));
    expect(has('launch')).toBe(true);
    expect(has('-is:archived')).toBe(true);
    expect(has('is:archived')).toBe(false);
  });

  it('a 2-letter word reads titles only', () => {
    const [cond] = searchConditions(parseSearchQuery('ab'), ctx);
    expect(cond!.sql).toContain('c.title ILIKE');
    expect(cond!.sql).not.toContain('comments');
  });
});

describe('search cursors', () => {
  it('round-trips each order and refuses the other order or junk', () => {
    const u = encodeCursor({order: 'updated', at: 1_800_000_000_123, id: 42});
    expect(decodeCursor(u, 'updated')).toEqual({order: 'updated', at: 1_800_000_000_123, id: 42});
    expect(decodeCursor(u, 'due')).toBeNull();
    const d = encodeCursor({order: 'due', due: '2027-01-05', id: 9});
    expect(decodeCursor(d, 'due')).toEqual({order: 'due', due: '2027-01-05', id: 9});
    expect(decodeCursor(encodeCursor({order: 'due', due: null, id: 9}), 'due')).toEqual({order: 'due', due: null, id: 9});
    for (const junk of ['', '123', 'u1.0', 'd2027-02-30.4', 'dn.99999999999', "u1.1' OR 1=1", 'x1.1', 'u999999999999999.1', 'u253402300800000.1', 'd0000-01-01.1']) {
      expect(decodeCursor(junk, 'updated'), junk).toBeNull();
      expect(decodeCursor(junk, 'due'), junk).toBeNull();
    }
  });

  it('keeps cursors inside the dates Postgres takes (years 0001 to 9999)', () => {
    expect(decodeCursor('u253402300799999.1', 'updated')).toEqual({order: 'updated', at: 253402300799999, id: 1});
    expect(decodeCursor('u0.1', 'updated')).toEqual({order: 'updated', at: 0, id: 1});
    expect(decodeCursor('d0001-01-01.1', 'due')).toEqual({order: 'due', due: '0001-01-01', id: 1});
    expect(decodeCursor('d9999-12-31.1', 'due')).toEqual({order: 'due', due: '9999-12-31', id: 1});
    expect(decodeCursor('d0000-12-31.1', 'due')).toBeNull();
  });

  it('the keyset condition is parameterised', () => {
    const cond = afterCursor({order: 'due', due: '2027-01-05', id: 9})!;
    expect(cond.sql).not.toContain('2027');
    expect(afterCursor(null)).toBeNull();
  });
});

describe('search snippets', () => {
  it('turns Markdown into one plain line', () => {
    expect(snippetText('**Bold** and _it_ with [a link](https://x.test) ![img](https://x.test/i.png)\n> quote\n- [ ] task', 1, 90)).toBe('Bold and it with a link quote task');
  });
  it('marks a cut start and end with an ellipsis', () => {
    expect(snippetText('middle words', 30, 200)).toBe('…middle words…');
    expect(snippetText('whole', 1, 5)).toBe('whole');
    expect(snippetText(null, 0, 0)).toBeNull();
    expect(snippetText('***', 1, 3)).toBeNull();
  });
});
