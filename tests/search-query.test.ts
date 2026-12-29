import {describe, expect, it} from 'vitest';

import {
  DUE_VALUES,
  HAS_VALUES,
  IS_VALUES,
  MAX_OPERATORS,
  MAX_QUERY_LENGTH,
  MAX_TERMS,
  OPERATOR_KEYS,
  PRIORITY_VALUES,
  isBlankQuery,
  normalizeQuery,
  operatorText,
  problemMessage,
  parseSearchQuery,
  primaryTerm,
  removeOperator,
  wordsOf,
} from '../src/lib/search-query';

/** The advanced search grammar (docs/product/features/advanced-search.md), shared by the server and the app. */
const terms = (q: string) => parseSearchQuery(q).terms.map(t => [t.text, t.negated, t.phrase]);
const ops = (q: string) => parseSearchQuery(q).operators.map(o => [o.key, o.value, o.negated]);
const problem = (q: string) => parseSearchQuery(q).problem;

describe('search query: words and phrases', () => {
  it('splits free words and collapses spaces', () => {
    expect(terms('  plan   the launch ')).toEqual([
      ['plan', false, false],
      ['the', false, false],
      ['launch', false, false],
    ]);
    expect(parseSearchQuery('  plan   the launch ').text).toBe('plan the launch');
    expect(ops('plan the launch')).toEqual([]);
    expect(problem('plan the launch')).toBeNull();
  });

  it('reads a quoted phrase as one term', () => {
    expect(terms('"release notes" draft')).toEqual([
      ['release notes', false, true],
      ['draft', false, false],
    ]);
  });

  it('a leading minus excludes a word or a phrase', () => {
    expect(terms('launch -draft -"old plan"')).toEqual([
      ['launch', false, false],
      ['draft', true, false],
      ['old plan', true, true],
    ]);
  });

  it('a lone minus, empty quotes and one-letter words are ignored', () => {
    expect(terms('- "" a launch')).toEqual([['launch', false, false]]);
    expect(isBlankQuery(parseSearchQuery('a'))).toBe(true);
    expect(isBlankQuery(parseSearchQuery('  '))).toBe(true);
    expect(isBlankQuery(parseSearchQuery('ab'))).toBe(false);
  });

  it('an unclosed quote runs to the end of the query', () => {
    expect(terms('launch "needs review')).toEqual([
      ['launch', false, false],
      ['needs review', false, true],
    ]);
    expect(ops('label:"needs review')).toEqual([['label', 'needs review', false]]);
  });

  it('a quote inside a word is kept as text', () => {
    expect(terms('o"brien')).toEqual([['o"brien', false, false]]);
  });

  it('keeps case of words but compares nothing itself (the server matches case-insensitively)', () => {
    expect(terms('Launch')).toEqual([['Launch', false, false]]);
  });
});

describe('search query: operators', () => {
  it('knows every operator key', () => {
    expect([...OPERATOR_KEYS].sort()).toEqual(['board', 'due', 'has', 'is', 'label', 'list', 'member', 'priority']);
  });

  it('reads name operators, with quoted values for spaces', () => {
    expect(ops('board:Roadmap list:"In progress" label:bug member:mia')).toEqual([
      ['board', 'Roadmap', false],
      ['list', 'In progress', false],
      ['label', 'bug', false],
      ['member', 'mia', false],
    ]);
    expect(terms('board:Roadmap list:"In progress" label:bug member:mia')).toEqual([]);
  });

  it('member:me in any case', () => {
    expect(ops('member:ME')).toEqual([['member', 'me', false]]);
  });

  it('keys and fixed values are case-insensitive', () => {
    expect(ops('Priority:HIGH DUE:Overdue Is:Done HAS:Attachments Label:Bug')).toEqual([
      ['priority', 'high', false],
      ['due', 'overdue', false],
      ['is', 'done', false],
      ['has', 'attachments', false],
      ['label', 'Bug', false],
    ]);
  });

  it('accepts every fixed value', () => {
    for (const value of PRIORITY_VALUES) expect(ops(`priority:${value}`)).toEqual([['priority', value, false]]);
    for (const value of DUE_VALUES) expect(ops(`due:${value}`)).toEqual([['due', value, false]]);
    for (const value of IS_VALUES) expect(ops(`is:${value}`)).toEqual([['is', value, false]]);
    for (const value of HAS_VALUES) expect(ops(`has:${value}`)).toEqual([['has', value, false]]);
    expect(PRIORITY_VALUES).toEqual(['urgent', 'high', 'medium', 'low', 'none']);
    expect(DUE_VALUES).toEqual(['overdue', 'today', 'week', 'month', 'none']);
    expect(IS_VALUES).toEqual(['open', 'done', 'archived']);
    expect(HAS_VALUES).toEqual(['attachments', 'checklist', 'cover', 'description', 'due']);
  });

  it('takes the singular and plural of has: values', () => {
    expect(ops('has:attachment has:checklists')).toEqual([
      ['has', 'attachments', false],
      ['has', 'checklist', false],
    ]);
  });

  it('a leading minus excludes an operator', () => {
    expect(ops('-label:bug -is:done -label:"needs review"')).toEqual([
      ['label', 'bug', true],
      ['is', 'done', true],
      ['label', 'needs review', true],
    ]);
  });

  it('an unknown key, or a known key without a value, is plain words', () => {
    expect(ops('color:red http://example.test label:')).toEqual([]);
    expect(terms('color:red http://example.test label:')).toEqual([
      ['color:red', false, false],
      ['http://example.test', false, false],
      ['label:', false, false],
    ]);
  });

  it('an empty quoted value is ignored', () => {
    expect(ops('label:"" launch')).toEqual([]);
    expect(terms('label:"" launch')).toEqual([['launch', false, false]]);
  });

  it('a query with only operators is valid', () => {
    const parsed = parseSearchQuery('is:open');
    expect(parsed.problem).toBeNull();
    expect(isBlankQuery(parsed)).toBe(false);
  });

  it('a wrong fixed value is a problem that names the key and the value', () => {
    expect(problem('priority:hot')).toEqual({code: 'bad_value', key: 'priority', value: 'hot'});
    expect(problem('due:soon')).toEqual({code: 'bad_value', key: 'due', value: 'soon'});
    expect(problem('is:closed')).toEqual({code: 'bad_value', key: 'is', value: 'closed'});
    expect(problem('has:votes')).toEqual({code: 'bad_value', key: 'has', value: 'votes'});
    expect(problem('priority:high')).toBeNull();
  });

  it('records where each operator is in the text, so a chip can remove it', () => {
    const parsed = parseSearchQuery('launch  label:"needs review" -is:done');
    expect(parsed.text).toBe('launch label:"needs review" -is:done');
    const [label, done] = parsed.operators;
    expect(parsed.text.slice(label!.start, label!.end)).toBe('label:"needs review"');
    expect(parsed.text.slice(done!.start, done!.end)).toBe('-is:done');
    expect(removeOperator(parsed.text, label!)).toBe('launch -is:done');
    expect(removeOperator(parsed.text, done!)).toBe('launch label:"needs review"');
  });
});

describe('search query: limits', () => {
  it('bounds the length', () => {
    expect(MAX_QUERY_LENGTH).toBe(200);
    expect(problem('a'.repeat(MAX_QUERY_LENGTH))).toBeNull();
    expect(problem('a'.repeat(MAX_QUERY_LENGTH + 1))).toEqual({code: 'too_long'});
    // Spaces collapse first: a long run of spaces does not count.
    expect(problem(`launch${' '.repeat(300)}plan`)).toBeNull();
  });

  it('bounds the number of operators', () => {
    expect(MAX_OPERATORS).toBe(10);
    expect(problem(Array(MAX_OPERATORS).fill('is:open').join(' '))).toBeNull();
    expect(problem(Array(MAX_OPERATORS + 1).fill('is:open').join(' '))).toEqual({code: 'too_many_operators'});
  });

  it('bounds the number of words', () => {
    expect(MAX_TERMS).toBe(8);
    expect(problem(Array(MAX_TERMS).fill('word').join(' '))).toBeNull();
    expect(problem(Array(MAX_TERMS + 1).fill('word').join(' '))).toEqual({code: 'too_many_words'});
  });
});

describe('search query: helpers', () => {
  it('writes an operator back as it is typed', () => {
    expect(operatorText({key: 'label', value: 'needs review', negated: true})).toBe('-label:"needs review"');
    expect(operatorText({key: 'is', value: 'done', negated: false})).toBe('is:done');
  });

  it('says what is wrong in words', () => {
    expect(problemMessage({code: 'too_long'})).toBe('Use at most 200 characters.');
    expect(problemMessage({code: 'bad_value', key: 'priority', value: 'hot'})).toBe('priority: takes urgent, high, medium, low, none.');
  });

  it('normalizes spaces', () => {
    expect(normalizeQuery('  a \n b\t c  ')).toBe('a b c');
  });

  it('the primary term is the longest positive term', () => {
    expect(primaryTerm(parseSearchQuery('go launch -somethinglonger'))?.text).toBe('launch');
    expect(primaryTerm(parseSearchQuery('is:open'))).toBeNull();
    expect(primaryTerm(parseSearchQuery('-launch'))).toBeNull();
  });

  it('the plain words, for the board and people part of the palette', () => {
    expect(wordsOf(parseSearchQuery('road map -old label:x "big plan"'))).toBe('road map big plan');
    expect(wordsOf(parseSearchQuery('is:open'))).toBe('');
  });
});
