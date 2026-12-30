import {describe, expect, it} from 'vitest';

import {GALLERY, STARTERS} from '../src/content/templates';
import {
  BOARD_TEMPLATE_LIMITS as L,
  buildBoardPayload,
  dayFrom,
  daysAfter,
  flowFromTemplate,
  parseBoardPayload,
  previewOf,
  starterPayload,
  type BoardPayload,
  type SourceBoard,
} from '../src/server/board-template';

/** Board templates with content: the payload parser, the build from a board, flow remapping (docs/product/features/board-templates.md). */

const TODAY = new Date('2026-12-30T15:00:00Z');
const day = (s: string) => new Date(`${s}T00:00:00Z`);

const base = (): BoardPayload => ({
  kind: 'board',
  version: 2,
  description: 'Sprint board',
  lists: [
    {name: 'To do', color: null, wipLimit: null},
    {name: 'Done', color: '#30A46C', wipLimit: 5},
  ],
  labels: [{name: 'Bug', color: '#E5484D'}],
  fields: [
    {name: 'Size', type: 'dropdown', options: [{name: 'S', color: '#0090FF'}, {name: 'L', color: '#E5484D'}]},
    {name: 'Owner', type: 'person', options: []},
  ],
  cards: [
    {list: 0, title: 'Parent', description: '', labels: [0], priority: 'high', done: false, cover: 'red', parent: null, dueInDays: 3, startInDays: 1, checklists: [{title: 'Steps', items: [{text: 'One', done: true}]}], fields: [{field: 0, value: 1}]},
    {list: 1, title: 'Child', description: '', labels: [], priority: 'none', done: true, cover: null, parent: 0, dueInDays: null, startInDays: null, checklists: [], fields: []},
  ],
  flows: [{name: 'Done means complete', enabled: true, config: {trigger: {kind: 'card_moved', laneId: 2}, conditions: [], actions: [{type: 'complete', done: true}]}}],
});

const ok = (v: unknown) => {
  const r = parseBoardPayload(v);
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}: ${r.error.message}`);
  return r.value;
};
const refused = (v: unknown) => expect(parseBoardPayload(v).ok).toBe(false);
const withCards = (cards: unknown[]) => ({...base(), cards});
const withFlow = (config: unknown) => ({...base(), flows: [{name: 'F', enabled: true, config}]});

describe('board template payload: parse', () => {
  it('accepts a full version 2 payload as it is', () => {
    expect(ok(base())).toEqual(base());
  });

  it('reads a version 1 payload (lane names only) as version 2 with lists', () => {
    for (const v1 of [{lanes: ['To do', 'Done']}, {kind: 'board', lanes: ['To do', 'Done']}, {kind: 'board', version: 1, lanes: ['To do', 'Done']}]) {
      expect(ok(v1)).toEqual({kind: 'board', version: 2, description: '', lists: [{name: 'To do', color: null, wipLimit: null}, {name: 'Done', color: null, wipLimit: null}], labels: [], fields: [], cards: [], flows: []});
    }
    refused({lanes: ['']});
    refused({lanes: 'To do'});
    refused({lanes: ['a'], cards: []});
    refused({version: 3, kind: 'board'});
  });

  it('has no place for people, emails, comments, files, votes or links', () => {
    for (const key of ['members', 'watchers', 'webhooks', 'comments']) refused({...base(), [key]: []});
    const card = base().cards[0]!;
    for (const key of ['assignees', 'members', 'watchers', 'comments', 'attachments', 'votes', 'mirrors', 'links', 'coverFileId', 'dueAt', 'createdBy', 'email']) {
      refused(withCards([{...card, [key]: [1]}]));
    }
    // A person field's definition travels; a value for it never does.
    refused(withCards([{...card, fields: [{field: 1, value: 7}]}]));
    // Checklist items carry no assignee.
    refused(withCards([{...card, checklists: [{title: 'x', items: [{text: 'a', assigneeId: 3}]}]}]));
    // Absolute dates are refused: only days after the board is made.
    refused(withCards([{...card, dueInDays: '2027-01-01'}]));
  });

  it('refuses a payload with hostile keys or types', () => {
    refused(JSON.parse('{"kind":"board","version":2,"__proto__":{"admin":true}}'));
    refused(null);
    refused([]);
    refused('board');
    refused({...base(), lists: [{name: 'x', color: 'red'}]});
    refused({...base(), lists: [{name: 'x\u202Ey', color: null}]});
    refused({...base(), labels: [{name: 'x', color: 'javascript:alert(1)'}]});
    refused(withCards([{...base().cards[0]!, list: 9}]));
    refused(withCards([{...base().cards[0]!, list: -1}]));
    refused(withCards([{...base().cards[0]!, list: 0.5}]));
    refused(withCards([{...base().cards[0]!, labels: [3]}]));
    refused(withCards([{...base().cards[0]!, labels: [0, 0]}]));
    refused(withCards([{...base().cards[0]!, priority: 'now'}]));
    refused(withCards([{...base().cards[0]!, cover: 'chartreuse'}]));
    refused(withCards([{...base().cards[0]!, dueInDays: L.maxDays + 1}]));
    refused(withCards([{...base().cards[0]!, dueInDays: 1, startInDays: 2}]));
    refused(withCards([{...base().cards[0]!, fields: [{field: 0, value: 5}]}]));
    refused(withCards([{...base().cards[0]!, fields: [{field: 0, value: 0}, {field: 0, value: 1}]}]));
    refused({...base(), fields: [{name: 'Link', type: 'url', options: []}], cards: [{...base().cards[0]!, fields: [{field: 0, value: 'javascript:alert(1)'}]}]});
    refused({...base(), fields: [{name: 'T', type: 'text', options: [{name: 'x', color: '#000000'}]}], cards: []});
  });

  it('keeps sub-cards to one level, never a card under itself', () => {
    const [p, c] = base().cards;
    refused(withCards([{...p!, parent: 0}]));
    refused(withCards([p, c, {...c!, parent: 1}]));
    refused(withCards([p, {...c!, parent: 5}]));
    refused(withCards([p, ...Array.from({length: L.subCards + 1}, () => c)]));
  });

  it('holds the caps', () => {
    const card = {list: 0, title: 'c'};
    expect(parseBoardPayload(withCards(Array.from({length: L.cards}, () => card))).ok).toBe(true);
    refused(withCards(Array.from({length: L.cards + 1}, () => card)));
    refused({...base(), cards: [], lists: Array.from({length: L.lists + 1}, (_, i) => ({name: `l${i}`, color: null}))});
    refused({...base(), cards: [], labels: Array.from({length: L.labels + 1}, () => ({name: 'x', color: '#000000'}))});
    refused({...base(), flows: Array.from({length: L.flows + 1}, () => base().flows[0])});
    refused(withCards([{...card, checklists: Array.from({length: L.checklists + 1}, () => ({title: 't', items: []}))}]));
    refused(withCards(Array.from({length: 21}, () => ({...card, checklists: [{title: 't', items: Array.from({length: 100}, () => ({text: 'i'}))}]}))));
    refused({...base(), flows: Array.from({length: 11}, (_, i) => ({name: `b${i}`, config: {trigger: {kind: 'card_button'}, conditions: [], actions: [{type: 'complete', done: true}]}}))});
    // The whole payload: 512 KB of JSON.
    const big = Array.from({length: 30}, () => ({...card, description: 'x'.repeat(19_000)}));
    expect(parseBoardPayload(withCards(big))).toMatchObject({ok: false, error: {code: 'too_big'}});
  });

  it('refuses flows that name people, other boards, email recipients or things outside the template', () => {
    const t = {kind: 'card_moved', laneId: 2};
    const done = {type: 'complete', done: true};
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'assign', userId: 4}]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'notify', target: 'user', userId: 4}]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'unassign', userId: 4}]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'email', to: 'user', userId: 4, subject: 's', body: 'b'}]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'move_board', boardId: 4, laneId: 1}]}));
    refused(withFlow({trigger: {kind: 'member_added', userId: 4}, conditions: [], actions: [done]}));
    refused(withFlow({trigger: t, conditions: [{type: 'member', userId: 4, has: true}], actions: [done]}));
    refused(withFlow({trigger: {kind: 'card_moved', laneId: 3}, conditions: [], actions: [done]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'add_label', labelId: 2}]}));
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'set_field', fieldId: 2, value: 1}]})); // a person field
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'set_field', fieldId: 1, value: 3}]})); // no third option
    refused(withFlow({trigger: t, conditions: [], actions: [{type: 'move', laneId: 2}]})); // back into the list that started it
    refused(withFlow({trigger: t, conditions: [], actions: []}));
    // Allowed: no person named.
    ok(withFlow({trigger: {kind: 'member_added', userId: null}, conditions: [{type: 'member', userId: null, has: true}], actions: [{type: 'notify', target: 'assignees'}, {type: 'unassign', userId: null}, {type: 'email', to: 'assignees', subject: 's', body: 'b'}]}));
    ok(withFlow({trigger: t, conditions: [{type: 'label', labelId: 1, has: true}], actions: [{type: 'set_field', fieldId: 1, value: 2}, {type: 'add_label', labelId: 1}, {type: 'move', laneId: 1}]}));
  });

  it('parses every built-in starter, and only those with content are in the gallery', () => {
    for (const s of STARTERS) {
      const p = starterPayload(s.id);
      expect(p, s.id).not.toBeNull();
      expect(p!.cards.length).toBe(s.cards.length);
    }
    expect(GALLERY.map(s => s.slug)).toEqual(['team-sprint', 'content-calendar', 'personal-tasks']);
    expect(GALLERY.every(s => s.cards.length > 0 && s.labels.length > 0)).toBe(true);
    expect(starterPayload('nope')).toBeNull();
    expect(starterPayload('sprint', ['A', 'B', 'C', 'D'])!.lists.map(l => l.name)).toEqual(['A', 'B', 'C', 'D']);
  });
});

describe('board template payload: build from a board', () => {
  const src = (): SourceBoard & {cards: (SourceBoard['cards'][number] & Record<string, unknown>)[]} => ({
    lanes: [
      {id: 10, name: 'To do', colorHex: null, wipLimit: null},
      {id: 11, name: 'Done', colorHex: '#30a46c', wipLimit: 3},
    ],
    labels: [{id: 20, name: 'Bug', colorHex: '#E5484D'}],
    fields: [
      {id: 30, name: 'Size', type: 'dropdown', options: [{id: 300, name: 'S', colorHex: '#0090FF'}, {id: 301, name: 'L', colorHex: '#E5484D'}]},
      {id: 31, name: 'Owner', type: 'person', options: []},
      {id: 32, name: 'Tags', type: 'multi', options: [{id: 320, name: 'a', colorHex: '#000000'}, {id: 321, name: 'b', colorHex: '#000000'}]},
      {id: 33, name: 'When', type: 'date', options: []},
    ],
    cards: [
      {
        id: 101, laneId: 11, position: 'a0', title: 'Second list card', descriptionMd: '', priority: 'none', completedAt: day('2026-12-01'), coverColor: null, parentCardId: 100,
        dueDate: null, startDate: null, labels: [], checklists: [], fieldValues: [], fieldOptions: [],
      },
      {
        id: 100, laneId: 10, position: 'a1', title: 'Parent', descriptionMd: 'Body', priority: 'high', completedAt: null, coverColor: 'red', parentCardId: null,
        dueDate: day('2027-01-06'), startDate: day('2026-12-29'),
        labels: [{labelId: 20}, {labelId: 999}],
        checklists: [{title: 'Steps', items: [{text: 'One', doneAt: TODAY}, {text: 'Two', doneAt: null}]}],
        fieldValues: [
          {fieldId: 30, textValue: null, numberValue: null, dateValue: null, boolValue: null, optionId: 301, urlValue: null},
          // A person value: never kept (the row would only carry its id, the build never asks for it).
          {fieldId: 31, textValue: null, numberValue: null, dateValue: null, boolValue: null, optionId: null, urlValue: null},
          {fieldId: 33, textValue: null, numberValue: null, dateValue: day('2027-01-30'), boolValue: null, optionId: null, urlValue: null},
        ],
        fieldOptions: [{fieldId: 32, optionId: 321}, {fieldId: 32, optionId: 320}],
        // Whatever else a caller might pass in is never copied.
        members: [{userId: 7, email: 'mia@example.test'}],
        comments: [{body: 'secret'}],
      },
      {
        id: 102, laneId: 99, position: 'a0', title: 'On an archived list', descriptionMd: '', priority: 'none', completedAt: null, coverColor: null, parentCardId: null,
        dueDate: null, startDate: null, labels: [], checklists: [], fieldValues: [], fieldOptions: [],
      },
    ],
    flows: [
      {name: 'Done', enabled: true, config: {trigger: {kind: 'card_moved', laneId: 11}, conditions: [{type: 'label', labelId: 20, has: true}], actions: [{type: 'complete', done: true}, {type: 'assign', userId: 7}, {type: 'set_field', fieldId: 30, value: 300}]}},
      {name: 'Only Bob', enabled: true, config: {trigger: {kind: 'card_created', laneId: null}, conditions: [{type: 'member', userId: 7, has: true}], actions: [{type: 'complete', done: true}]}},
      {name: 'Away', enabled: false, config: {trigger: {kind: 'card_created', laneId: 10}, conditions: [], actions: [{type: 'move_board', boardId: 5, laneId: 50}, {type: 'email', to: 'user', userId: 7, subject: 's', body: 'b'}]}},
      {name: 'Archived lane', enabled: true, config: {trigger: {kind: 'card_moved', laneId: 99}, conditions: [], actions: [{type: 'complete', done: true}]}},
      {name: 'Broken', enabled: true, config: {nonsense: true}},
      {name: 'Notify', enabled: false, config: {trigger: {kind: 'card_button'}, conditions: [], actions: [{type: 'notify', target: 'assignees', userId: null}, {type: 'move', laneId: 10}]}},
    ],
  });

  it('keeps lists, labels, fields and open cards of open lists, in list then position order', () => {
    const {payload} = buildBoardPayload(src(), {description: 'D', cards: true, today: TODAY});
    expect(payload.lists).toEqual([{name: 'To do', color: null, wipLimit: null}, {name: 'Done', color: '#30A46C', wipLimit: 3}]);
    expect(payload.labels).toEqual([{name: 'Bug', color: '#E5484D'}]);
    expect(payload.fields.map(f => [f.name, f.type, f.options.length])).toEqual([['Size', 'dropdown', 2], ['Owner', 'person', 0], ['Tags', 'multi', 2], ['When', 'date', 0]]);
    expect(payload.cards.map(c => c.title)).toEqual(['Parent', 'Second list card']);
    const [parent, child] = payload.cards;
    expect(parent).toMatchObject({list: 0, labels: [0], priority: 'high', cover: 'red', done: false, parent: null, dueInDays: 7, startInDays: -1});
    expect(parent!.checklists).toEqual([{title: 'Steps', items: [{text: 'One', done: true}, {text: 'Two', done: false}]}]);
    expect(parent!.fields).toEqual([{field: 0, value: 1}, {field: 3, value: 31}, {field: 2, value: [0, 1]}]);
    expect(child).toMatchObject({list: 1, done: true, parent: 0});
    expect(parseBoardPayload(payload).ok).toBe(true);
  });

  it('never carries a person, an email or a comment', () => {
    const {payload} = buildBoardPayload(src(), {description: '', cards: true, today: TODAY});
    const text = JSON.stringify(payload);
    expect(text).not.toMatch(/@|mia|secret|members|userId":7|comments/);
    expect(payload.cards[0]!.fields.some(f => f.field === 1)).toBe(false);
  });

  it('keeps no cards when asked, but keeps lists, labels, fields and flows', () => {
    const {payload} = buildBoardPayload(src(), {description: '', cards: false, today: TODAY});
    expect(payload.cards).toEqual([]);
    expect(payload.lists).toHaveLength(2);
    expect(payload.flows.length).toBeGreaterThan(0);
  });

  it('remaps flows to positions and drops what cannot travel, with counts', () => {
    const {payload, dropped} = buildBoardPayload(src(), {description: '', cards: true, today: TODAY});
    expect(payload.flows.map(f => f.name)).toEqual(['Done', 'Notify']);
    expect(payload.flows[0]!.config).toEqual({
      trigger: {kind: 'card_moved', laneId: 2},
      conditions: [{type: 'label', labelId: 1, has: true}],
      actions: [{type: 'complete', done: true}, {type: 'set_field', fieldId: 1, value: 1}],
    });
    expect(payload.flows[1]).toMatchObject({enabled: false, config: {actions: [{type: 'notify', target: 'assignees', userId: null}, {type: 'move', laneId: 1}]}});
    // Only Bob (member condition), Away (no action left), Archived lane, Broken: 4 flows; the assign: 1 action.
    expect(dropped).toEqual({flows: 4, actions: 1});
  });

  it('turns template flows back into a new board\u2019s ids', () => {
    const {payload} = buildBoardPayload(src(), {description: '', cards: true, today: TODAY});
    const config = flowFromTemplate(payload.flows[0]!.config, {lanes: [500, 501], labels: [600], fields: [700, 701, 702, 703], options: [[800, 801], [], [802, 803], []]});
    expect(config).toEqual({
      trigger: {kind: 'card_moved', laneId: 501},
      conditions: [{type: 'label', labelId: 600, has: true}],
      actions: [{type: 'complete', done: true}, {type: 'set_field', fieldId: 700, value: 800}],
    });
  });

  it('stores dates as days after the save and turns them back after the new board is made', () => {
    expect(daysAfter(day('2027-01-06'), TODAY)).toBe(7);
    expect(daysAfter(day('2026-12-30'), TODAY)).toBe(0);
    expect(daysAfter(day('2010-01-01'), TODAY)).toBeNull();
    expect(daysAfter(null, TODAY)).toBeNull();
    expect(dayFrom(7, new Date('2027-03-01T23:59:00Z'))!.toISOString().slice(0, 10)).toBe('2027-03-08');
    expect(dayFrom(null, TODAY)).toBeNull();
  });

  it('previews lists with card counts', () => {
    expect(previewOf(base())).toEqual({description: 'Sprint board', lists: [{name: 'To do', cards: 1}, {name: 'Done', cards: 1}], cards: 2, labels: 1, fields: 2, flows: 1});
  });
});

describe('board template activity', () => {
  it('says which template a board came from, and only on that kind of row', async () => {
    const {shapeBoardActivity} = await import('../src/server/board-activity');
    const {activitySentence} = await import('../src/app/boards/activity-logic');
    const row = {
      id: '1', kind: 'board.from_template', created_at: TODAY, actor_name: 'Ana', flow_name: null, card_id: null, card_title: null, from_name: null, to_name: null, list_name: null,
      label_name: null, field_name: null, person_name: null, meta_name: 'Team sprint', meta_count: null, bulk_action: null, from_board: null, to_board: null,
    };
    const item = shapeBoardActivity(row, 3);
    expect(item.template).toBe('Team sprint');
    expect(activitySentence(item)).toEqual({key: 'ba.board.fromTemplate', slots: [], vars: {template: 'Team sprint'}});
    expect('template' in shapeBoardActivity({...row, kind: 'board.created'}, 3)).toBe(false);
  });
});
