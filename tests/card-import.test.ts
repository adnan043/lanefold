import {describe, expect, it} from 'vitest';

import {parseCsv, guessDelimiter} from '../src/lib/csv';
import {
  CARD_IMPORT_LIMITS,
  checkGenCard,
  checkPeople,
  chunkGenCards,
  detectDateOrder,
  guessMapping,
  isJiraHeader,
  jiraAuthor,
  jiraPriority,
  jiraToMarkdown,
  laneCards,
  parseDay,
  parseJiraComment,
  planFromCsv,
  planFromJira,
  type GenCard,
} from '../src/lib/card-import';
import {jsonBytes} from '../src/lib/trello-import';

const genCard = (extra: Partial<GenCard> = {}): GenCard => ({
  ext: 'r2', lane: 'l1', title: 'A card', desc: '', due: null, done: false, priority: 'none', labels: [], people: [], parent: null, comments: [], ...extra,
});

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, line breaks in quotes, CRLF and a BOM', () => {
    const text = '\uFEFFTitle,Notes\r\n"Fix, now","He said ""hi""\nand left"\r\nPlain,\n';
    const {rows, delimiter} = parseCsv(text);
    expect(delimiter).toBe(',');
    expect(rows).toEqual([
      ['Title', 'Notes'],
      ['Fix, now', 'He said "hi"\nand left'],
      ['Plain', ''],
    ]);
  });

  it('guesses semicolon and tab delimiters from the header, ignoring quoted ones', () => {
    expect(guessDelimiter('a;b;"c,d,e"\n1;2;3')).toBe(';');
    expect(guessDelimiter('a\tb\tc')).toBe('\t');
    expect(parseCsv('a;b\n1;2').rows).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('skips blank lines and caps rows', () => {
    const {rows, cutRows, cutCols} = parseCsv('a\n\n1\n2\n\n3\n', {maxRows: 2});
    expect(rows).toEqual([['a'], ['1']]);
    // Every row past the cap is counted, blank lines are not.
    expect([cutRows, cutCols]).toEqual([2, 0]);
    expect(parseCsv('a,b,c\n1,2,3', {maxCols: 2})).toMatchObject({rows: [['a', 'b'], ['1', '2']], cutRows: 0, cutCols: 1});
  });
});

describe('dates', () => {
  it('reads ISO, slashes, month names and Jira dates; refuses dates that do not exist', () => {
    expect(parseDay('2026-03-04')).toBe('2026-03-04');
    expect(parseDay('2026-03-04T10:00:00Z')).toBe('2026-03-04');
    expect(parseDay('2026/3/4')).toBe('2026-03-04');
    expect(parseDay('04 Mar 2026')).toBe('2026-03-04');
    expect(parseDay('Mar 4, 2026')).toBe('2026-03-04');
    expect(parseDay('04/Mar/26 10:21 AM')).toBe('2026-03-04');
    expect(parseDay('2026-02-30')).toBeNull();
    expect(parseDay('next tuesday')).toBeNull();
    expect(parseDay('')).toBeNull();
  });

  it('decides day-first or month-first from the column', () => {
    expect(detectDateOrder(['3/4/2026', '25/12/2026'])).toBe('dmy');
    expect(detectDateOrder(['3/4/2026', '12/25/2026'])).toBe('mdy');
    expect(parseDay('3/4/2026', 'mdy')).toBe('2026-03-04');
    expect(parseDay('3/4/2026', 'dmy')).toBe('2026-04-03');
    expect(parseDay('04.03.2026')).toBe('2026-03-04');
  });
});

describe('CSV import plan', () => {
  const header = ['Name', 'Notes', 'Status', 'Tags', 'Due date', 'Priority', 'Done', 'Assignee'];

  it('guesses the mapping from the header', () => {
    expect(guessMapping(header)).toEqual({title: 0, description: 1, list: 2, labels: 3, due: 4, priority: 5, done: 6, people: 7});
    expect(guessMapping(['Foo', 'Summary']).title).toBe(1);
    expect(guessMapping(['Foo']).title).toBeNull();
  });

  it('builds lists in file order, labels by name, people by name, and counts what it leaves out', () => {
    const rows = [
      header,
      ['Write spec', 'the spec', 'Doing', 'docs; urgent', '2026-03-04', 'High', 'no', 'Ana Lopez, Bo'],
      ['Ship', '', '', 'Docs', 'someday', 'wat', 'yes', 'ana lopez; eve@example.com'],
      ['', '', 'Doing', '', '', '', '', ''],
      ['Review', '', 'Todo', '', '04/03/2026', 'low', 'true', ''],
    ];
    const res = planFromCsv(rows, guessMapping(header), 'My board');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const {plan, warnings, people, summary} = res;
    // An empty list goes to the first list the file names ("Doing"); "To do" only when it names none.
    expect(plan.lanes.map(l => l.name)).toEqual(['Doing', 'Todo']);
    expect(plan.labels.map(l => l.name)).toEqual(['docs', 'urgent']);
    expect(plan.cards.map(c => c.title)).toEqual(['Write spec', 'Ship', 'Review']);
    expect(plan.cards[0]).toMatchObject({lane: 'l1', due: '2026-03-04', priority: 'high', done: false, labels: ['b1', 'b2'], people: ['Ana Lopez', 'Bo']});
    expect(plan.cards[1]).toMatchObject({lane: 'l1', due: null, priority: 'none', done: true, labels: ['b1'], people: ['ana lopez']});
    expect(people).toEqual(['Ana Lopez', 'Bo']);
    expect(summary).toMatchObject({cards: 3, lanes: 2, labels: 2, people: 2});
    const w = Object.fromEntries(warnings.map(x => [x.code, x.count]));
    expect(w).toMatchObject({rows_no_title: 1, due_unreadable: 1, priority_unknown: 1, people_email_skipped: 1});
    // Never an email address anywhere in the plan.
    expect(JSON.stringify(plan)).not.toMatch(/@/);
  });

  it('needs a title column and at least one titled row', () => {
    const m = guessMapping(header);
    expect(planFromCsv([header], m, 'x')).toEqual({ok: false, error: 'empty'});
    expect(planFromCsv([header, ['a']], {...m, title: null}, 'x')).toEqual({ok: false, error: 'no_title'});
  });

  it('caps cards at 2,000 and splits a list past 500 cards', () => {
    const rows = [['Title'], ...Array.from({length: 2100}, (_, i) => [`Card ${i}`])];
    const res = planFromCsv(rows, guessMapping(['Title']), 'Big');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.plan.cards).toHaveLength(CARD_IMPORT_LIMITS.cards);
    expect(res.plan.lanes.map(l => l.name)).toEqual(['To do', 'To do (2)', 'To do (3)', 'To do (4)']);
    expect(res.summary.maxLaneCards).toBe(500);
    expect(laneCards(res.plan).map(l => l.cards)).toEqual([500, 500, 500, 500]);
    expect(res.warnings).toEqual(expect.arrayContaining([{code: 'cards_over_limit', count: 100}, {code: 'lists_split', count: 3}]));
    // Every chunk fits the server's limits.
    for (const chunk of chunkGenCards(res.plan.cards)) {
      expect(chunk.length).toBeLessThanOrEqual(CARD_IMPORT_LIMITS.chunkCards);
      expect(jsonBytes(chunk)).toBeLessThanOrEqual(CARD_IMPORT_LIMITS.chunkBytes + chunk.length);
      for (const c of chunk) expect(checkGenCard(c).ok).toBe(true);
    }
  });
});

describe('Jira import plan', () => {
  const header = ['Summary', 'Issue key', 'Issue id', 'Parent id', 'Status', 'Priority', 'Resolution', 'Assignee', 'Reporter', 'Due date', 'Labels', 'Labels', 'Description', 'Comment', 'Comment', 'Attachment'];
  const row = (o: Partial<Record<string, string>>, labels: [string, string] = ['', ''], comments: [string, string] = ['', '']) => [
    o.summary ?? '', o.key ?? '', o.id ?? '', o.parent ?? '', o.status ?? '', o.priority ?? '', o.resolution ?? '', o.assignee ?? '', o.reporter ?? '', o.due ?? '',
    labels[0], labels[1], o.description ?? '', comments[0], comments[1], o.attachment ?? '',
  ];

  it('recognises Jira by its header', () => {
    expect(isJiraHeader(header)).toBe(true);
    expect(isJiraHeader(['Title', 'Notes'])).toBe(false);
    expect(planFromJira([['Title']], 'x')).toEqual({ok: false, error: 'not_jira'});
  });

  it('maps statuses to lists, priorities, labels, done, comments and the issue key footer', () => {
    const rows = [
      header,
      row({summary: 'Epic', key: 'PRJ-1', id: '100', status: 'In Progress', priority: 'Highest', assignee: 'Ana Lopez', reporter: 'Bo Chen', due: '04/Mar/26 10:21 AM', description: 'h2. Goal\n*bold* and {{code}}'}, ['backend', 'api'], [
        '01/Feb/26 9:00 AM;557058:0a1b2c3d-1111-2222-3333-444455556666;First; with semicolon',
        '02/Feb/26 9:00 AM;Carla Diaz;Second',
      ]),
      row({summary: 'Story', key: 'PRJ-2', id: '101', parent: '100', status: 'Done', priority: 'Trivial', resolution: 'Done', reporter: 'x@example.com', attachment: '01/Feb/26;u;file.png;https://x'}),
      row({summary: 'Sub-task', key: 'PRJ-3', id: '102', parent: 'PRJ-2', status: 'To Do', priority: 'Weird'}),
      row({summary: 'Orphan', key: 'PRJ-4', id: '103', parent: '999', status: 'In Progress', resolution: 'Unresolved'}),
    ];
    const res = planFromJira(rows, 'Jira board');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const {plan, warnings} = res;
    expect(plan.lanes.map(l => l.name)).toEqual(['In Progress', 'Done', 'To Do']);
    expect(plan.labels.map(l => l.name)).toEqual(['backend', 'api']);
    const byKey = Object.fromEntries(plan.cards.map(c => [c.ext, c]));
    expect(byKey['PRJ-1']).toMatchObject({priority: 'urgent', due: '2026-03-04', done: false, people: ['Ana Lopez'], parent: null, labels: ['b1', 'b2']});
    expect(byKey['PRJ-1']!.desc).toBe('## Goal\n**bold** and `code`\n\n---\nImported from Jira: PRJ-1 · Reporter: Bo Chen');
    expect(byKey['PRJ-1']!.comments).toEqual([
      {by: 'a Jira user', at: '2026-02-01T00:00:00.000Z', text: 'First; with semicolon'},
      {by: 'Carla Diaz', at: '2026-02-02T00:00:00.000Z', text: 'Second'},
    ]);
    // Story is a sub-card of the epic; its sub-task is two levels down and stays a plain card; the orphan has no parent in the file.
    expect(byKey['PRJ-2']).toMatchObject({parent: 'PRJ-1', done: true, priority: 'low'});
    expect(byKey['PRJ-2']!.desc).toBe('Imported from Jira: PRJ-2');
    expect(byKey['PRJ-3']).toMatchObject({parent: null, priority: 'none'});
    expect(byKey['PRJ-4']).toMatchObject({parent: null, done: false});
    // Parents are sent before their sub-cards.
    expect(plan.cards.findIndex(c => c.ext === 'PRJ-1')).toBeLessThan(plan.cards.findIndex(c => c.ext === 'PRJ-2'));
    const w = Object.fromEntries(warnings.map(x => [x.code, x.count]));
    expect(w).toMatchObject({subtask_depth: 1, parent_missing: 1, priority_unknown: 1, attachments_skipped: 1});
    expect(res.summary.subCards).toBe(1);
    expect(JSON.stringify(plan)).not.toMatch(/@/);
    for (const c of plan.cards) expect(checkGenCard(c).ok).toBe(true);
  });

  it('skips repeated issue keys', () => {
    const res = planFromJira([header, row({summary: 'A', key: 'K-1'}), row({summary: 'B', key: 'K-1'})], 'x');
    expect(res.ok && res.plan.cards.length).toBe(1);
    expect(res.ok && res.warnings).toEqual([{code: 'duplicate_keys', count: 1}]);
  });

  it('reads a wide export (hundreds of repeated Comment columns) in full', () => {
    const gap = Array.from({length: 320}, () => '');
    const text = [
      ['Summary', 'Issue key', 'Issue id', 'Status', ...gap.map(() => 'Comment'), 'Parent', 'Status Category'],
      ['A', 'P-1', '1', 'Open', ...gap, '', 'Done'],
      ['B', 'P-2', '2', 'Open', ...gap, '1', 'Done'],
    ].map(r => r.join(',')).join('\n');
    const res = planFromJira(parseCsv(text).rows, 'x');
    expect(res.ok && res.summary.subCards).toBe(1);
    expect(res.ok && res.plan.cards.every(c => c.done)).toBe(true);
  });

  it('counts what it leaves out or shortens: comments, unread rows and columns', () => {
    const head = ['Summary', 'Issue key', 'Description', ...Array.from({length: 20}, () => 'Comment')];
    const res = planFromJira([head, ['A', 'P-1', 'd'.repeat(9000), ...Array.from({length: 20}, () => `01/Jan/26;Bo;${'c'.repeat(5000)}`)]], 'x', {rows: 8000, cols: 3});
    if (!res.ok) throw new Error('not ok');
    const kept = res.plan.cards[0]!.comments;
    expect(kept.length).toBeLessThan(20);
    expect(kept.every(c => c.text.length === 2000 && !('cut' in c))).toBe(true);
    const warnings = Object.fromEntries(res.warnings.map(w => [w.code, w.count]));
    expect(warnings).toEqual({comments_too_big: 20 - kept.length, text_shortened: 1, cards_over_limit: 8000, columns_over_limit: 3});
  });

  it('converts simple wiki markup and leaves code untouched', () => {
    expect(jiraToMarkdown('h1. Title\n* one\n** two\n# first\nbq. quote\nSee [docs|https://x.test/a] and [https://y.test]')).toBe(
      '# Title\n- one\n  - two\n1. first\n> quote\nSee [docs](https://x.test/a) and https://y.test'
    );
    expect(jiraToMarkdown('{code:js}\nconst *a* = 1;\n{code}\n_it_')).toBe('```\nconst *a* = 1;\n```\n*it*');
    expect(jiraToMarkdown('{noformat}raw{noformat}')).toBe('```\nraw\n```');
    expect(jiraToMarkdown('{color:red}red{color} text')).toBe('red text');
    // Text after a one-line block, or after its closing tag, is ordinary text again.
    expect(jiraToMarkdown('{code}x{code} tail\n*bold*')).toBe('```\nx\n```\ntail\n**bold**');
    expect(jiraToMarkdown('{code}\nx\n{code} after\n_it_')).toBe('```\nx\n```\nafter\n*it*');
    expect(jiraToMarkdown('{code}a{code} {noformat}b{noformat}')).toBe('```\na\n```\n```\nb\n```');
    expect(jiraToMarkdown('[evil|javascript:alert(1)]')).toBe('[evil|javascript:alert(1)]');
  });

  it('never writes an account id or an email as a comment author', () => {
    expect(jiraAuthor('ann@example.com')).toBe('a Jira user');
    expect(jiraAuthor('5b10a2844c20165700ede21g'.slice(0, 23) + 'f')).toBe('a Jira user');
    expect(jiraAuthor('JIRAUSER10100')).toBe('a Jira user');
    expect(jiraAuthor('Ana Lopez')).toBe('Ana Lopez');
    expect(parseJiraComment('just text')).toEqual({by: 'a Jira user', at: '', text: 'just text'});
    expect(parseJiraComment('  ')).toBeNull();
    expect(jiraPriority('Blocker')).toBe('urgent');
    expect(jiraPriority('Critical')).toBe('high');
  });
});

describe('checkGenCard (the server re-check of every chunk)', () => {
  it('accepts a card as the planners make it', () => {
    const ok = checkGenCard(genCard({people: ['Ana', 'ana'], labels: ['b1', 'b1'], parent: 'r3', comments: [{by: 'Bo', at: '', text: 'hi'}]}));
    expect(ok).toEqual({ok: true, value: genCard({people: ['ana'], labels: ['b1'], parent: 'r3', comments: [{by: 'Bo', at: '', text: 'hi'}]})});
  });

  it('refuses anything else, never repairs it', () => {
    const bad = [
      genCard({ext: 'bad id!'}),
      genCard({title: ''}),
      genCard({title: 'x'.repeat(201)}),
      genCard({due: '2026-02-30'}),
      {...genCard(), priority: 'critical'},
      genCard({people: ['ann@example.com']}),
      genCard({people: [' padded ']}),
      genCard({people: Array.from({length: 11}, (_, i) => `P${i}`)}),
      genCard({parent: 'r2'}),
      genCard({comments: [{by: 'x@example.com', at: '', text: 'hi'}]}),
      genCard({comments: Array.from({length: 21}, () => ({by: 'a', at: '', text: 'b'}))}),
      {...genCard(), done: 'yes'},
      'not a card',
    ];
    for (const b of bad) expect(checkGenCard(b).ok, JSON.stringify(b).slice(0, 80)).toBe(false);
  });

  it('checks the people list of a dry run or start: names only, never an email', () => {
    expect(checkPeople(['Ana', 'Bo']).ok).toBe(true);
    expect(checkPeople(['a@b.co']).ok).toBe(false);
    expect(checkPeople('Ana').ok).toBe(false);
    expect(checkPeople(Array.from({length: 501}, (_, i) => `P${i}`)).ok).toBe(false);
  });
});
