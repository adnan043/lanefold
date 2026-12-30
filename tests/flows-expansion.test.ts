import {describe, expect, it} from 'vitest';

import {readFlowEvents} from '../src/server/after-response';
import {dayInZone, matches, type CardFacts} from '../src/server/flows/conditions';
import {crossRules, type Errors, MAX_ACTIONS, parseActions, parseConditions, parseTrigger, readConfig, references} from '../src/server/flows/config';
import {emailJobKey, emailKey, epochHour, renderFlowEmail} from '../src/server/flows/email';
import {eventMatches, type FlowEvent} from '../src/server/flows/engine';
import {readEmailJob} from '../src/server/flows/mailer';
import {duePeriod, latestSlot, nextSlot, slotAfter, startPeriod} from '../src/server/flows/schedule';
import {readSweep} from '../src/server/jobs/flows';
import {bulkFlowEvents} from '../src/server/routes/card-bulk';
import {localSlot} from '../src/app/flows/flow-editor';

/** Roadmap item 11 (docs/product/features/flows-expansion.md): the pure parts. */

const card = (over: Partial<CardFacts> = {}): CardFacts => ({id: 1, priority: 'none', dueDate: null, completedAt: null, labelIds: [], userIds: [], ...over});
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe('new triggers', () => {
  it('parses every new trigger, with its optional label / person / lane', () => {
    const e: Errors = {};
    for (const kind of ['card_completed', 'comment_posted', 'due_set', 'checklist_done', 'card_archived', 'card_button'] as const) {
      expect(parseTrigger({kind}, e)).toEqual({kind});
    }
    expect(parseTrigger({kind: 'label_added'}, e)).toEqual({kind: 'label_added', labelId: null});
    expect(parseTrigger({kind: 'label_added', labelId: 7}, e)).toEqual({kind: 'label_added', labelId: 7});
    expect(parseTrigger({kind: 'member_added', userId: 3}, e)).toEqual({kind: 'member_added', userId: 3});
    expect(parseTrigger({kind: 'board_button', laneId: 4}, e)).toEqual({kind: 'board_button', laneId: 4});
    expect(parseTrigger({kind: 'schedule', every: 'week', day: 1, hour: 9}, e)).toEqual({kind: 'schedule', every: 'week', day: 1, hour: 9, laneId: null});
    expect(parseTrigger({kind: 'schedule', every: 'month', day: 28, hour: 23, laneId: 2}, e)).toEqual({kind: 'schedule', every: 'month', day: 28, hour: 23, laneId: 2});
    expect(e).toEqual({});
  });

  it('refuses bad trigger fields', () => {
    const e: Errors = {};
    expect(parseTrigger({kind: 'label_added', labelId: 'x'}, e)).toBeNull();
    expect(parseTrigger({kind: 'member_added', userId: -1}, e)).toBeNull();
    expect(parseTrigger({kind: 'schedule', every: 'day', day: 1, hour: 1}, e)).toBeNull();
    const w: Errors = {};
    expect(parseTrigger({kind: 'schedule', every: 'week', day: 8, hour: 1}, w)).toBeNull();
    expect(parseTrigger({kind: 'schedule', every: 'month', day: 29, hour: 1}, w)).toBeNull();
    const h: Errors = {};
    expect(parseTrigger({kind: 'schedule', every: 'week', day: 2, hour: 24}, h)).toBeNull();
    expect(Object.keys(e).sort()).toEqual(['trigger.every', 'trigger.labelId', 'trigger.userId']);
    expect(Object.keys(w)).toEqual(['trigger.day']);
    expect(Object.keys(h)).toEqual(['trigger.hour']);
  });

  it('matches an event to its trigger', () => {
    const e = (over: Partial<FlowEvent>): FlowEvent => ({kind: 'label_added', workspaceId: 1, boardId: 1, cardId: 1, laneId: 0, ...over});
    expect(eventMatches({kind: 'label_added', labelId: null}, e({labelId: 5}))).toBe(true);
    expect(eventMatches({kind: 'label_added', labelId: 5}, e({labelId: 5}))).toBe(true);
    expect(eventMatches({kind: 'label_added', labelId: 6}, e({labelId: 5}))).toBe(false);
    expect(eventMatches({kind: 'member_added', userId: null}, e({kind: 'member_added', userId: 2}))).toBe(true);
    expect(eventMatches({kind: 'member_added', userId: 3}, e({kind: 'member_added', userId: 2}))).toBe(false);
    expect(eventMatches({kind: 'card_moved', laneId: 4}, e({kind: 'card_moved', laneId: 4, fromLaneId: 4}))).toBe(false);
    expect(eventMatches({kind: 'card_moved', laneId: 4}, e({kind: 'card_moved', laneId: 4, fromLaneId: 3}))).toBe(true);
    expect(eventMatches({kind: 'card_completed'}, e({kind: 'card_completed'}))).toBe(true);
  });
});

describe('conditions', () => {
  it('reads the old {labelId} shape as "has the label" and parses the new list', () => {
    expect(parseConditions({labelId: 4}, {})).toEqual([{type: 'label', labelId: 4, has: true}]);
    expect(parseConditions({labelId: null}, {})).toEqual([]);
    expect(parseConditions(undefined, {})).toEqual([]);
    const list = [
      {type: 'label', labelId: 1, has: false},
      {type: 'member', userId: null, has: true},
      {type: 'due', when: 'within', days: 3},
    ];
    expect(parseConditions(list, {})).toEqual([
      {type: 'label', labelId: 1, has: false},
      {type: 'member', userId: null, has: true},
      {type: 'due', when: 'within', days: 3},
    ]);
    expect(parseConditions([{type: 'priority', priority: 'high', is: true}, {type: 'done', done: false}, {type: 'due', when: 'overdue'}], {})).toEqual([
      {type: 'priority', priority: 'high', is: true},
      {type: 'done', done: false},
      {type: 'due', when: 'overdue', days: null},
    ]);
  });

  it('refuses more than 3 and bad ones', () => {
    const e: Errors = {};
    expect(parseConditions([{type: 'done', done: true}, {type: 'done', done: true}, {type: 'done', done: true}, {type: 'done', done: true}], e)).toEqual([]);
    expect(Object.keys(e)).toEqual(['conditions']);
    const f: Errors = {};
    parseConditions([{type: 'priority', priority: 'huge', is: true}, {type: 'due', when: 'within', days: 31}, {type: 'nope'}], f);
    parseConditions([{type: 'label', labelId: 1}], f);
    expect(Object.keys(f).sort()).toEqual(['conditions.0.has', 'conditions.0.priority', 'conditions.1.days', 'conditions.2']);
  });

  it('matches cards: labels, people, priority, due, done (all must hold)', () => {
    const today = '2026-12-30';
    expect(matches([{type: 'label', labelId: 1, has: true}], card({labelIds: [1]}), today)).toBe(true);
    expect(matches([{type: 'label', labelId: 1, has: false}], card({labelIds: [1]}), today)).toBe(false);
    expect(matches([{type: 'member', userId: 5, has: true}], card({userIds: [5]}), today)).toBe(true);
    expect(matches([{type: 'member', userId: 5, has: false}], card({userIds: [6]}), today)).toBe(true);
    expect(matches([{type: 'member', userId: null, has: true}], card(), today)).toBe(false);
    expect(matches([{type: 'member', userId: null, has: false}], card(), today)).toBe(true);
    expect(matches([{type: 'priority', priority: 'high', is: true}], card({priority: 'high'}), today)).toBe(true);
    expect(matches([{type: 'priority', priority: 'high', is: false}], card({priority: 'high'}), today)).toBe(false);
    expect(matches([{type: 'due', when: 'none', days: null}], card(), today)).toBe(true);
    expect(matches([{type: 'due', when: 'none', days: null}], card({dueDate: day(today)}), today)).toBe(false);
    expect(matches([{type: 'due', when: 'overdue', days: null}], card({dueDate: day('2026-12-29')}), today)).toBe(true);
    expect(matches([{type: 'due', when: 'overdue', days: null}], card({dueDate: day('2026-12-29'), completedAt: new Date()}), today)).toBe(false);
    expect(matches([{type: 'due', when: 'overdue', days: null}], card({dueDate: day(today)}), today)).toBe(false);
    expect(matches([{type: 'due', when: 'within', days: 2}], card({dueDate: day('2027-01-01')}), today)).toBe(true);
    expect(matches([{type: 'due', when: 'within', days: 1}], card({dueDate: day('2027-01-01')}), today)).toBe(false);
    expect(matches([{type: 'due', when: 'within', days: 0}], card({dueDate: day('2026-12-29')}), today)).toBe(false);
    expect(matches([{type: 'done', done: true}], card({completedAt: new Date()}), today)).toBe(true);
    expect(matches([{type: 'done', done: false}], card({completedAt: new Date()}), today)).toBe(false);
    expect(matches([{type: 'label', labelId: 1, has: true}, {type: 'done', done: false}], card({labelIds: [1], completedAt: new Date()}), today)).toBe(false);
    expect(matches([], card(), today)).toBe(true);
  });
});

describe('new actions', () => {
  it(`parses every new action and allows ${MAX_ACTIONS}`, () => {
    const e: Errors = {};
    const out = parseActions([
      {type: 'remove_label', labelId: 1},
      {type: 'unassign', userId: null},
      {type: 'set_due', days: 3, hour: 9},
      {type: 'set_priority', priority: 'urgent'},
      {type: 'complete', done: true},
    ], e);
    expect(out).toEqual([
      {type: 'remove_label', labelId: 1},
      {type: 'unassign', userId: null},
      {type: 'set_due', days: 3, hour: 9},
      {type: 'set_priority', priority: 'urgent'},
      {type: 'complete', done: true},
    ]);
    expect(parseActions([
      {type: 'archive'},
      {type: 'add_checklist', title: ' Launch ', items: [' a ', 'b']},
      {type: 'set_field', fieldId: 4, value: ' text '},
      {type: 'move_board', boardId: 2, laneId: 3},
      {type: 'email', to: 'watchers', subject: 'Due: {card}', body: 'Please look at {card} in {list}.'},
    ], e)).toEqual([
      {type: 'archive'},
      {type: 'add_checklist', title: 'Launch', items: ['a', 'b']},
      {type: 'set_field', fieldId: 4, value: 'text'},
      {type: 'move_board', boardId: 2, laneId: 3},
      {type: 'email', to: 'watchers', userId: null, subject: 'Due: {card}', body: 'Please look at {card} in {list}.'},
    ]);
    expect(parseActions([{type: 'set_due', days: null}, {type: 'set_field', fieldId: 4, value: null}, {type: 'set_field', fieldId: 4, value: 12.5}, {type: 'set_field', fieldId: 4, value: true}], e)).toEqual([
      {type: 'set_due', days: null, hour: null},
      {type: 'set_field', fieldId: 4, value: null},
      {type: 'set_field', fieldId: 4, value: 12.5},
      {type: 'set_field', fieldId: 4, value: true},
    ]);
    expect(e).toEqual({});
  });

  it('refuses bad new actions with field names', () => {
    const e: Errors = {};
    parseActions([
      {type: 'set_due', days: 366},
      {type: 'set_priority', priority: 'p1'},
      {type: 'add_checklist', title: 'x', items: Array.from({length: 11}, () => 'i')},
      {type: 'email', to: 'user', subject: 'a', body: 'b'},
      {type: 'email', to: 'anyone@example.test', subject: 'a', body: 'b'},
    ], e);
    expect(Object.keys(e).sort()).toEqual(['actions.0.days', 'actions.1.priority', 'actions.2.items', 'actions.3.userId', 'actions.4.to']);
    const m: Errors = {};
    parseActions([{type: 'email', to: 'assignees', subject: 'x'.repeat(101), body: 'b'}, {type: 'email', to: 'assignees', subject: 's', body: 'x'.repeat(1001)}, {type: 'move_board', boardId: 1}, {type: 'complete'}, {type: 'set_field', fieldId: 1, value: {}}], m);
    expect(Object.keys(m).sort()).toEqual(['actions.0.subject', 'actions.1.body', 'actions.2.laneId', 'actions.3.done', 'actions.4.value']);
  });

  it('a "card archived" flow may only notify or email; a move back into its trigger lane is refused', () => {
    const archived = crossRules({trigger: {kind: 'card_archived'}, conditions: [], actions: [{type: 'notify', target: 'assignees', userId: null}, {type: 'comment', body: 'x'}]});
    expect(Object.keys(archived)).toEqual(['actions.1']);
    const loop = crossRules({trigger: {kind: 'card_moved', laneId: 4}, conditions: [], actions: [{type: 'move', laneId: 4}]});
    expect(Object.keys(loop)).toEqual(['actions.0.laneId']);
  });

  it('lists every reference, the trigger and conditions included', () => {
    const cfg = readConfig({
      trigger: {kind: 'member_added', userId: 3},
      conditions: [{type: 'label', labelId: 5, has: true}, {type: 'member', userId: 4, has: false}],
      actions: [{type: 'remove_label', labelId: 6}, {type: 'unassign', userId: 7}, {type: 'set_field', fieldId: 8, value: 1}, {type: 'move_board', boardId: 9, laneId: 10}, {type: 'email', to: 'user', userId: 11, subject: 's', body: 'b'}],
    })!;
    expect(references(cfg)).toEqual({laneIds: [], labelIds: [5, 6], userIds: [3, 4, 7, 11], fieldIds: [8], boards: [{boardId: 9, laneId: 10}]});
  });
});

describe('schedules (UTC)', () => {
  const week = {every: 'week' as const, day: 1, hour: 9}; // Mondays 09:00
  it('finds the latest slot', () => {
    // 2026-12-30 is a Wednesday.
    expect(latestSlot(week, new Date('2026-12-30T12:00:00Z')).toISOString()).toBe('2026-12-28T09:00:00.000Z');
    expect(latestSlot(week, new Date('2026-12-28T08:59:00Z')).toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect(latestSlot({every: 'week', day: 7, hour: 0}, new Date('2026-12-27T00:00:00Z')).toISOString()).toBe('2026-12-27T00:00:00.000Z');
    expect(latestSlot({every: 'month', day: 15, hour: 6}, new Date('2026-12-30T00:00:00Z')).toISOString()).toBe('2026-12-15T06:00:00.000Z');
    expect(latestSlot({every: 'month', day: 15, hour: 6}, new Date('2027-01-10T00:00:00Z')).toISOString()).toBe('2026-12-15T06:00:00.000Z');
  });

  it('runs once per period, never a period already run, never a missed one late', () => {
    const at = new Date('2026-12-28T10:00:00Z');
    expect(duePeriod(week, at, null)).toBe('2026-12-28');
    expect(duePeriod(week, at, day('2026-12-21'))).toBe('2026-12-28');
    expect(duePeriod(week, at, day('2026-12-28'))).toBeNull(); // a retried hourly job
    expect(duePeriod(week, new Date('2026-12-29T09:00:00Z'), day('2026-12-21'))).toBeNull(); // 24 h later: missed
    expect(duePeriod(week, new Date('2026-12-28T08:00:00Z'), day('2026-12-21'))).toBeNull(); // not yet (last week's slot already run)
  });

  it('a schedule saved after this period\'s slot first runs at the next one', () => {
    const saved = new Date('2026-12-28T09:30:00Z');
    const start = startPeriod(week, saved);
    expect(start.toISOString().slice(0, 10)).toBe('2026-12-28');
    expect(duePeriod(week, new Date('2026-12-28T10:00:00Z'), start)).toBeNull();
    expect(duePeriod(week, new Date('2027-01-04T09:05:00Z'), start)).toBe('2027-01-04');
  });
});

describe('the email action', () => {
  it('keys are made of our own ids: one per person, flow, card and hour', () => {
    expect(emailKey(1, 2, 3, 4)).toBe('flowmail-1-2-3-4');
    expect(emailJobKey(1, 2, 0, 4)).toBe('flow-email-1-2-0-4');
    expect(epochHour(3_600_000 * 10 + 5)).toBe(10);
  });

  it('fills placeholders, keeps line breaks, defangs links and addresses the author typed, and links the card', () => {
    const mail = renderFlowEmail({
      subject: 'Due soon: {card}\r\nBcc: x', body: 'Look at {card} in {list} on {board}.\nWrite to boss@evil.example or visit http://evil.example', flowName: 'Reminder',
      card: 'Fix <login>', list: 'Doing', board: 'Web', link: 'https://site.test/app/b/1/c/2', appLink: 'https://site.test/app/',
    });
    expect(mail.subject).toBe('Due soon: Fix <login> Bcc: x');
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.text).toContain('Look at Fix <login> in Doing on Web.');
    expect(mail.text).toContain('https://site.test/app/b/1/c/2');
    expect(mail.text).not.toContain('boss@evil.example');
    expect(mail.text).toContain('boss@\u2060evil.\u2060example');
    expect(mail.html).toContain('Fix &lt;login&gt;');
    expect(mail.html).not.toContain('<login>');
    expect(mail.html).toContain('href="https://site.test/app/b/1/c/2"');
    expect(mail.html).not.toContain('href="http://evil');
    expect(mail.text).toContain('https://site.test/app/settings/notifications');
  });

  it('defangs once, at the end, the subject too: a placeholder is never split by a space', () => {
    const mail = renderFlowEmail({subject: 'See example.com about {card}', body: '{card} at {board}', flowName: 'F', card: 'Visit site.example', list: 'l', board: 'a@b.example', link: 'https://x.test/app/b/1/c/1', appLink: 'https://x.test/app/'});
    expect(mail.subject).toBe('See example.\u2060com about Visit site.\u2060example');
    expect(mail.text).toContain('Visit site.\u2060example at a@\u2060b.\u2060example');
    expect(mail.text).not.toContain('site. example');
  });

  it('speaks the recipient\'s language around the author\'s text', () => {
    const mail = renderFlowEmail({subject: 's', body: 'b', flowName: 'F', card: 'c', list: 'l', board: 'B', link: 'https://x.test/app/b/1/c/1', appLink: 'https://x.test/app/', locale: 'de'});
    expect(mail.text).toContain('Die Automatisierung');
    expect(mail.html).toContain('lang="de"');
  });
});

describe('job data', () => {
  it('reads email and sweep jobs strictly', () => {
    expect(readEmailJob({email: {flowId: 1, workspaceId: 2, boardId: 3, cardId: 4, index: 0, hour: 5, by: null}})).toEqual({flowId: 1, workspaceId: 2, boardId: 3, cardId: 4, index: 0, hour: 5, by: null});
    expect(readEmailJob({email: {flowId: 1, workspaceId: 2, boardId: 3, cardId: 4, index: 10, hour: 5}})).toBeNull();
    expect(readEmailJob({email: {flowId: 'x'}})).toBeNull();
    expect(readSweep({sweep: {flowId: 1, workspaceId: 2, after: 0, left: 200, scanned: 0, by: 7, token: 'b1'}})).toEqual({flowId: 1, workspaceId: 2, after: 0, left: 200, scanned: 0, page: 0, by: 7, token: 'b1'});
    expect(readSweep({sweep: {flowId: 1, workspaceId: 2, after: 9, left: 20, scanned: 50, page: 3, by: null, token: 's1'}})?.page).toBe(3);
    expect(readSweep({sweep: {flowId: 1, workspaceId: 2, after: 9, left: 20, scanned: 50, page: -1, by: null, token: 's1'}})).toBeNull();
    expect(readSweep({sweep: {flowId: 1, workspaceId: 2, after: 0, left: 201, scanned: 0, by: null, token: 'b1'}})).toBeNull();
    expect(readSweep({sweep: {flowId: 1, workspaceId: 2, after: 0, left: 1, scanned: 0, by: null, token: 'no spaces'}})).toBeNull();
  });

  it('reads the new card events (label, person, actor) and refuses mixed batches', () => {
    const base = {workspaceId: 1, boardId: 2, cardId: 3, laneId: 0};
    expect(readFlowEvents({events: [{...base, kind: 'label_added', labelId: 4, actorId: 9}]})).toEqual([{...base, kind: 'label_added', labelId: 4, actorId: 9}]);
    expect(readFlowEvents({events: [{...base, kind: 'card_archived', actorId: null}]})).toEqual([{...base, kind: 'card_archived', actorId: null}]);
    expect(readFlowEvents({events: [{...base, kind: 'card_button'}]})).toBeNull();
    expect(readFlowEvents({events: [{...base, kind: 'due_set'}, {...base, kind: 'card_completed'}]})).toBeNull();
    expect(readFlowEvents({events: [{...base, kind: 'member_added', userId: 'x'}]})).toBeNull();
  });

  it('a bulk action fires the matching trigger on the cards it changed', () => {
    const base = {workspaceId: 1, boardId: 2, actorId: 3};
    expect(bulkFlowEvents({cardIds: [5, 6], action: 'label_add', labelId: 9}, [6], base)).toEqual([{...base, cardId: 6, laneId: 0, kind: 'label_added', labelId: 9}]);
    expect(bulkFlowEvents({cardIds: [5], action: 'assign', userId: 4}, [5], base)).toEqual([{...base, cardId: 5, laneId: 0, kind: 'member_added', userId: 4}]);
    expect(bulkFlowEvents({cardIds: [5], action: 'archive'}, [5], base).map(e => e.kind)).toEqual(['card_archived']);
    expect(bulkFlowEvents({cardIds: [5], action: 'set_due', dueDate: day('2027-01-01')}, [5], base).map(e => e.kind)).toEqual(['due_set']);
    expect(bulkFlowEvents({cardIds: [5], action: 'set_due', dueDate: null}, [5], base)).toEqual([]);
    expect(bulkFlowEvents({cardIds: [5], action: 'label_remove', labelId: 9}, [5], base)).toEqual([]);
  });
});

describe('review fixes', () => {
  it('knows the slot after a slot and the next slot after now (UTC)', () => {
    const week = {every: 'week' as const, day: 3, hour: 8};
    const month = {every: 'month' as const, day: 28, hour: 23};
    expect(slotAfter(week, new Date('2027-01-06T08:00:00Z')).toISOString()).toBe('2027-01-13T08:00:00.000Z');
    expect(slotAfter(month, new Date('2027-01-28T23:00:00Z')).toISOString()).toBe('2027-02-28T23:00:00.000Z');
    expect(nextSlot(week, new Date('2027-01-06T08:00:00Z')).toISOString()).toBe('2027-01-13T08:00:00.000Z');
    expect(nextSlot(week, new Date('2027-01-06T07:59:00Z')).toISOString()).toBe('2027-01-06T08:00:00.000Z');
    expect(nextSlot(month, new Date('2027-12-29T00:00:00Z')).toISOString()).toBe('2028-01-28T23:00:00.000Z');
  });

  it('reads a day in a time zone, UTC when the zone is unknown', () => {
    const at = new Date('2027-01-06T20:00:00Z');
    expect(dayInZone(at, 'Australia/Sydney')).toBe('2027-01-07');
    expect(dayInZone(at, 'America/Los_Angeles')).toBe('2027-01-06');
    expect(dayInZone(at, 'Not/AZone')).toBe('2027-01-06');
    expect(dayInZone(at, null)).toBe('2027-01-06');
  });

  it('shows a UTC slot in the viewer\'s zone for the editor\'s hints', () => {
    expect(localSlot('en-GB', 'UTC', 9)).toBeNull();
    expect(localSlot('en-GB', 'Asia/Kolkata', 9)).toBe('14:30');
    expect(localSlot('en-GB', 'Australia/Sydney', 20, {every: 'week', day: 1}, day('2026-12-30'))).toBe('Tuesday 07:00');
    // Summer time: the hour is read on the slot's coming date, not on a fixed winter day.
    expect(localSlot('en-GB', 'America/New_York', 14, undefined, day('2026-07-15'))).toBe('10:00');
    expect(localSlot('en-GB', 'America/New_York', 14, undefined, day('2026-01-15'))).toBe('09:00');
    expect(localSlot('en-GB', 'America/New_York', 14, {every: 'week', day: 7}, day('2026-07-15'))).toBe('Sunday 10:00');
    // Day 1 of the next month (the 1st has passed): November 1st 2026 is after the clocks went back.
    expect(localSlot('en-GB', 'America/New_York', 14, {every: 'month', day: 1}, day('2026-10-15'))).toBe('09:00');
  });
});
