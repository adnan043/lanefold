import {describe, expect, it} from 'vitest';

import {
  draftFromFlow, draftToInput, emptyDraft, fieldValue, firstErrorField, moveAction, newAction, newCondition, runMessageKey, serverErrors, validateDraft, type FlowT,
} from '../src/app/flows/logic';

const valid = () => ({...emptyDraft(), name: 'Assign', actions: [{...newAction('assign'), userId: '5'}]});

describe('flows logic', () => {
  it('accepts a minimal draft and builds the request', () => {
    const d = valid();
    expect(validateDraft(d)).toEqual({});
    expect(draftToInput(d)).toEqual({name: 'Assign', enabled: true, trigger: {kind: 'card_created', laneId: null}, conditions: [], actions: [{type: 'assign', userId: 5}]});
  });

  it('checks the name, the required lane of a move trigger and the due days', () => {
    expect(validateDraft({...valid(), name: ' '}).name).toBe('required');
    expect(validateDraft({...valid(), name: 'x'.repeat(81)}).name).toBe('too_long');
    expect(validateDraft({...valid(), kind: 'card_moved'})['trigger.laneId']).toBe('required');
    expect(validateDraft({...valid(), kind: 'daily_due', dueInDays: '31'})['trigger.dueInDays']).toBe('out_of_range');
    expect(validateDraft({...valid(), kind: 'daily_due', dueInDays: 'a'})['trigger.dueInDays']).toBe('invalid');
    expect(validateDraft({...valid(), kind: 'daily_due', dueInDays: '0'})).toEqual({});
  });

  it('checks each action by position and the action count', () => {
    expect(validateDraft({...valid(), actions: []}).actions).toBe('no_actions');
    expect(validateDraft({...valid(), actions: Array.from({length: 6}, () => newAction())}).actions).toBe('too_many');
    const errors = validateDraft({...valid(), actions: [{...newAction('assign'), userId: '1'}, newAction('add_label'), {...newAction('comment'), body: ' '}, newAction('notify')]});
    expect(errors['actions.1.labelId']).toBe('required');
    expect(errors['actions.2.body']).toBe('required');
    expect(errors['actions.3.userId']).toBeUndefined(); // notify the assignees needs no person
    expect(validateDraft({...valid(), actions: [{...newAction('notify'), target: 'user'}]})['actions.0.userId']).toBe('required');
    expect(validateDraft({...valid(), actions: [{...newAction('comment'), body: 'x'.repeat(501)}]})['actions.0.body']).toBe('too_long');
  });

  it('refuses a move back into the lane that fired the flow', () => {
    const d = {...valid(), kind: 'card_moved' as const, laneId: '7', actions: [{...newAction('move'), laneId: '7'}]};
    expect(validateDraft(d)['actions.0.laneId']).toBe('loop');
    expect(validateDraft({...d, actions: [{...newAction('move'), laneId: '8'}]})).toEqual({});
  });

  it('round-trips a flow through the draft', () => {
    const flow: FlowT = {
      id: 1, boardId: 2, name: 'Due soon', enabled: false, createdAt: '', updatedAt: '', lastRunOn: null, problems: [],
      trigger: {kind: 'daily_due', dueInDays: 2, laneId: 3}, conditions: [{type: 'label', labelId: 9, has: true}, {type: 'due', when: 'within', days: 3}],
      actions: [{type: 'add_label', labelId: 4}, {type: 'notify', target: 'user', userId: 6}, {type: 'comment', body: 'Hi'}],
    };
    const d = draftFromFlow(flow);
    expect(validateDraft(d)).toEqual({});
    const input = draftToInput(d);
    expect(input).toMatchObject({name: 'Due soon', enabled: false, trigger: flow.trigger, conditions: flow.conditions, actions: flow.actions});
  });

  it('maps server field codes and finds the first field', () => {
    const errors = serverErrors({'actions.1.laneId': 'not_found', name: 'weird'});
    expect(errors).toEqual({'actions.1.laneId': 'not_found', name: 'invalid'});
    expect(firstErrorField(valid(), errors)).toBe('name');
  });

  it('reorders actions without mutating', () => {
    const list = [1, 2, 3];
    expect(moveAction(list, 0, 1)).toEqual([2, 1, 3]);
    expect(moveAction(list, 0, -1)).toBe(list);
    expect(list).toEqual([1, 2, 3]);
  });

  it('builds the new triggers, conditions and actions (flows-expansion.md)', () => {
    const d = {
      ...valid(),
      kind: 'schedule' as const, every: 'month' as const, day: '15', hour: '9',
      conditions: [{...newCondition('member'), positive: false}, {...newCondition('priority'), priority: 'urgent' as const}, {...newCondition('done'), positive: false}],
      actions: [
        {...newAction('set_due'), days: '2', hour: '17'},
        {...newAction('email'), to: 'watchers' as const, subject: ' Due {card} ', body: 'Hello'},
        {...newAction('add_checklist'), title: 'QA', items: 'one\n\n two \n'},
        {...newAction('set_field'), fieldId: '4', value: '12.5'},
        {...newAction('move_board'), boardId: '8', laneId: '9'},
      ],
    };
    expect(validateDraft(d)).toEqual({});
    expect(draftToInput(d, new Map([[4, 'number']]))).toEqual({
      name: 'Assign', enabled: true,
      trigger: {kind: 'schedule', every: 'month', day: 15, hour: 9, laneId: null},
      conditions: [{type: 'member', userId: null, has: false}, {type: 'priority', priority: 'urgent', is: true}, {type: 'done', done: false}],
      actions: [
        {type: 'set_due', days: 2, hour: 17},
        {type: 'email', to: 'watchers', userId: null, subject: 'Due {card}', body: 'Hello'},
        {type: 'add_checklist', title: 'QA', items: ['one', 'two']},
        {type: 'set_field', fieldId: 4, value: 12.5},
        {type: 'move_board', boardId: 8, laneId: 9},
      ],
    });
  });

  it('checks the new rules: schedule ranges, conditions, archived-card actions, email and checklist limits', () => {
    expect(validateDraft({...valid(), kind: 'schedule', every: 'week', day: '8'})['trigger.day']).toBe('out_of_range');
    expect(validateDraft({...valid(), kind: 'schedule', every: 'month', day: '29'})['trigger.day']).toBe('out_of_range');
    expect(validateDraft({...valid(), kind: 'schedule', hour: '24'})['trigger.hour']).toBe('out_of_range');
    expect(validateDraft({...valid(), conditions: [newCondition('label')]})['conditions.0.labelId']).toBe('required');
    expect(validateDraft({...valid(), conditions: Array.from({length: 4}, () => newCondition('done'))}).conditions).toBe('too_many');
    expect(validateDraft({...valid(), kind: 'card_archived'})['actions.0.type']).toBe('archived_only');
    expect(validateDraft({...valid(), kind: 'card_archived', actions: [newAction('notify')]})).toEqual({});
    const email = validateDraft({...valid(), actions: [{...newAction('email'), to: 'user', subject: 'x'.repeat(101), body: ''}]});
    expect(email).toMatchObject({'actions.0.userId': 'required', 'actions.0.subject': 'too_long', 'actions.0.body': 'required'});
    expect(validateDraft({...valid(), actions: [{...newAction('add_checklist'), title: 'T', items: Array.from({length: 11}, (_, i) => `i${i}`).join('\n')}]})['actions.0.items']).toBe('too_many');
    expect(validateDraft({...valid(), actions: [{...newAction('set_due'), days: '366'}]})['actions.0.days']).toBe('out_of_range');
    expect(validateDraft({...valid(), actions: [{...newAction('set_due'), clear: true, days: 'x'}]})).toEqual({});
    expect(validateDraft({...valid(), actions: [newAction('move_board')]})['actions.0.boardId']).toBe('required');
  });

  it('types a custom field value and words a button press', () => {
    expect(fieldValue('checkbox', 'true')).toBe(true);
    expect(fieldValue('dropdown', '7')).toBe(7);
    expect(fieldValue('text', '  ')).toBeNull();
    expect(fieldValue('text', ' hi ')).toBe('hi');
    expect(runMessageKey({status: 'ok', reason: null, actionsDone: 2})).toBe('flows.run.done');
    expect(runMessageKey({status: 'ok', reason: null, actionsDone: 0})).toBe('flows.run.nothing');
    expect(runMessageKey({status: 'skipped', reason: 'conditions', actionsDone: 0})).toBe('flows.run.skipped');
    expect(runMessageKey({status: 'limit', reason: 'runs_spent', actionsDone: 0})).toBe('flows.run.limit');
  });
});
