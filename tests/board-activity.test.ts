import {readFileSync} from 'node:fs';
import {describe, expect, it} from 'vitest';

import {activitySentence, type BoardActivityItem, MARK, splitMarked} from '../src/app/boards/activity-logic';
import {type BoardActivityRow, shapeBoardActivity} from '../src/server/board-activity';
import en from '../src/i18n/messages/en.json';

// The board activity feed (docs/product/features/board-activity.md): what a row may tell, and its sentence.
const row = (over: Partial<BoardActivityRow>): BoardActivityRow => ({
  id: 10n,
  kind: 'card.moved',
  created_at: new Date('2026-12-28T10:00:00Z'),
  actor_name: 'Ana',
  flow_name: null,
  card_id: 7,
  card_title: 'Fix login',
  from_name: 'Doing',
  to_name: 'Done',
  list_name: null,
  label_name: null,
  field_name: null,
  person_name: null,
  meta_name: null,
  meta_count: null,
  bulk_action: null,
  from_board: null,
  to_board: null,
  ...over,
});

const item = (over: Partial<BoardActivityItem>): BoardActivityItem => ({
  id: '1', kind: 'card.updated', at: '2026-12-28T10:00:00.000Z', actor: 'Ana', flow: null, card: {id: 7, title: 'Fix login'},
  from: null, to: null, list: null, label: null, field: null, person: null, count: null, action: null, away: false, here: false, ...over,
});

describe('shapeBoardActivity (server)', () => {
  it('builds the answer field by field: a move inside the board names both lists', () => {
    expect(shapeBoardActivity(row({}), 3)).toEqual({
      id: '10', kind: 'card.moved', at: '2026-12-28T10:00:00.000Z', actor: 'Ana', flow: null, card: {id: 7, title: 'Fix login'},
      from: 'Doing', to: 'Done', list: null, label: null, field: null, person: null, count: null, action: null, away: false, here: false,
    });
  });

  it('a move to another board says "away" and names no list; a move in says "here" and names only our list', () => {
    const away = shapeBoardActivity(row({card_id: null, card_title: null, from_board: '3', to_board: '9', from_name: 'Doing', to_name: null}), 3);
    expect(away).toMatchObject({away: true, here: false, card: null, from: null, to: null});
    const here = shapeBoardActivity(row({from_board: '9', to_board: '3', from_name: null, to_name: 'Inbox'}), 3);
    expect(here).toMatchObject({away: false, here: true, from: null, to: 'Inbox'});
  });

  it('a Flow is named when no person acted; names fit only their own kind', () => {
    expect(shapeBoardActivity(row({actor_name: null, flow_name: 'Auto-done'}), 3)).toMatchObject({actor: null, flow: 'Auto-done'});
    expect(shapeBoardActivity(row({flow_name: 'Auto-done'}), 3).flow).toBeNull();
    // A person name only on member rows, a label only on label rows…
    expect(shapeBoardActivity(row({kind: 'card.updated', person_name: 'Raj', label_name: 'Bug'}), 3)).toMatchObject({person: null, label: null});
    expect(shapeBoardActivity(row({kind: 'board.member_added', person_name: 'Raj'}), 3).person).toBe('Raj');
    expect(shapeBoardActivity(row({kind: 'label.created', label_name: 'Bug'}), 3).label).toBe('Bug');
    expect(shapeBoardActivity(row({kind: 'label.created', label_name: ''}), 3).label).toBeNull();
  });

  it("a list or field row falls back to the name the row kept; counts and bulk actions only where they belong", () => {
    expect(shapeBoardActivity(row({kind: 'lane.created', list_name: null, meta_name: 'QA'}), 3).list).toBe('QA');
    expect(shapeBoardActivity(row({kind: 'lane.archived', list_name: 'Done', meta_name: null}), 3).list).toBe('Done');
    expect(shapeBoardActivity(row({kind: 'field.deleted', field_name: null, meta_name: 'Points'}), 3).field).toBe('Points');
    expect(shapeBoardActivity(row({kind: 'cards.bulk', meta_count: '12', bulk_action: 'move'}), 3)).toMatchObject({count: 12, action: 'move'});
    expect(shapeBoardActivity(row({kind: 'cards.bulk', meta_count: 'x', bulk_action: '<script>'}), 3)).toMatchObject({count: null, action: null});
    expect(shapeBoardActivity(row({kind: 'card.updated', meta_count: '12'}), 3).count).toBeNull();
  });

  it('never carries meta, an email or anything not named above', () => {
    const shaped = shapeBoardActivity(row({}), 3);
    expect(Object.keys(shaped).sort()).toEqual(['action', 'actor', 'at', 'away', 'card', 'count', 'field', 'flow', 'from', 'here', 'id', 'kind', 'label', 'list', 'person', 'to']);
  });
});

describe('activitySentence (panel)', () => {
  // Every kind the server writes today (grep of src/server), plus bulk actions: each has its own sentence or a family's.
  const KINDS = [
    'attachment.added', 'attachment.removed', 'attachment.renamed', 'board.archived', 'board.created', 'board.exported', 'board.import_started',
    'board.member_added', 'board.member_joined', 'board.member_left', 'board.member_removed', 'board.restored', 'board.updated',
    'card.archived', 'card.cover', 'card.created', 'card.field_set', 'card.label_added', 'card.label_removed', 'card.member_added',
    'card.member_removed', 'card.moved', 'card.recurrence_removed', 'card.recurrence_set', 'card.restored', 'card.template_applied',
    'card.updated', 'cards.bulk', 'checklist.created', 'checklist.deleted', 'checklist.item_added', 'checklist.item_deleted',
    'checklist.item_updated', 'checklist.renamed', 'comment.created', 'comment.deleted', 'comment.edited', 'field.created',
    'field.deleted', 'field.renamed', 'field.reordered', 'label.created', 'label.deleted', 'label.updated', 'lane.archived',
    'lane.created', 'lane.moved', 'lane.restored', 'lane.updated',
  ];
  const messages = en as Record<string, string>;
  const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();

  it('gives every recorded kind a real sentence (none falls to "made a change"), whose placeholders it fills', () => {
    for (const kind of KINDS) {
      const s = activitySentence(item({kind, count: 3, from: 'A', to: 'B'}));
      expect(s.key, kind).not.toBe('ba.other');
      expect(messages[s.key], kind).toBeTypeOf('string');
      expect(placeholders(messages[s.key]!), kind).toEqual(['name', ...s.slots, ...Object.keys(s.vars)].sort());
    }
    expect(activitySentence(item({kind: 'something.new'})).key).toBe('ba.other');
  });

  it('words a move by what is known', () => {
    expect(activitySentence(item({kind: 'card.moved', from: 'Doing', to: 'Done'}))).toEqual({key: 'ba.card.movedFromTo', slots: ['card'], vars: {from: 'Doing', to: 'Done'}});
    expect(activitySentence(item({kind: 'card.moved', to: 'Done'})).key).toBe('ba.card.movedTo');
    expect(activitySentence(item({kind: 'card.moved'})).key).toBe('ba.card.moved');
    expect(activitySentence(item({kind: 'card.moved', away: true, to: 'X'})).key).toBe('ba.card.movedAway');
    expect(activitySentence(item({kind: 'card.moved', here: true, to: 'Inbox'})).key).toBe('ba.card.movedHereTo');
    expect(activitySentence(item({kind: 'card.moved', here: true})).key).toBe('ba.card.movedHere');
  });

  it('bulk rows pick the action, else the general sentence, with the count', () => {
    expect(activitySentence(item({kind: 'cards.bulk', action: 'archive', count: 5}))).toEqual({key: 'ba.bulk.archive', slots: [], vars: {count: 5}});
    expect(activitySentence(item({kind: 'cards.bulk', action: 'set_due', count: 2})).key).toBe('ba.bulk.other');
  });

  it('splits a translated sentence into text and names, in the translation’s order', () => {
    const m = (k: string) => `${MARK}${k}${MARK}`;
    expect(splitMarked(`${m('name')} moved ${m('card')} to Done`)).toEqual([
      {text: '', slot: 'name'}, {text: ' moved ', slot: null}, {text: '', slot: 'card'}, {text: ' to Done', slot: null},
    ]);
    expect(splitMarked(`${m('card')} を ${m('name')} が移動`).map(p => p.slot)).toEqual(['card', null, 'name', null]);
  });

  it('every ba.* key is used by the panel or the sentence logic (no dead strings)', () => {
    const code = readFileSync(new URL('../src/app/boards/activity-logic.ts', import.meta.url), 'utf8') + readFileSync(new URL('../src/app/boards/activity-panel.tsx', import.meta.url), 'utf8');
    for (const key of Object.keys(messages).filter(k => k.startsWith('ba.'))) expect(code, key).toContain(`'${key}'`);
  });
});
