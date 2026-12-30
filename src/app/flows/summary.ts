import type {MessageKey, TFunction} from '../../i18n/core';
import type {FlowAction, FlowCondition, FlowT, Priority} from './logic';

/** What the flow's own ids resolve to; an id that is not in the maps reads as "(missing)". `weekday` 1 = Monday … 7 = Sunday. */
export type Names = {
  lane: (id: number) => string;
  label: (id: number) => string;
  user: (id: number) => string;
  field: (id: number) => string;
  weekday?: (day: number) => string;
};

const clip = (text: string, max = 40) => (text.length > max ? `${text.slice(0, max)}…` : text);
/** "09:00 UTC": schedules and due hours are in UTC (flows-expansion.md). */
export const utcHour = (hour: number) => `${String(hour).padStart(2, '0')}:00 UTC`;
const priority = (t: TFunction, p: Priority) => t(`card.priority.${p}` as MessageKey);

export function describeTrigger(t: TFunction, flow: FlowT, names: Names): string {
  const trigger = flow.trigger;
  const lane = trigger.laneId ? names.lane(trigger.laneId) : '';
  switch (trigger.kind) {
    case 'card_moved':
      return t('flows.sum.moved', {lane});
    case 'card_created':
      return lane ? t('flows.sum.createdIn', {lane}) : t('flows.sum.created');
    case 'daily_due': {
      const base = trigger.dueInDays === 0 ? t('flows.sum.dueToday') : trigger.dueInDays === 1 ? t('flows.sum.dueTomorrow') : t('flows.sum.dueIn', {days: trigger.dueInDays});
      return lane ? `${base} ${t('flows.sum.inLane', {lane})}` : base;
    }
    case 'card_completed':
      return t('flows.sum.completed');
    case 'label_added':
      return trigger.labelId ? t('flows.sum.labelAdded', {label: names.label(trigger.labelId)}) : t('flows.sum.labelAddedAny');
    case 'member_added':
      return trigger.userId ? t('flows.sum.memberAdded', {name: names.user(trigger.userId)}) : t('flows.sum.memberAddedAny');
    case 'comment_posted':
      return t('flows.sum.commented');
    case 'due_set':
      return t('flows.sum.dueSet');
    case 'checklist_done':
      return t('flows.sum.checklistDone');
    case 'card_archived':
      return t('flows.sum.archived');
    case 'card_button':
      return t('flows.sum.cardButton');
    case 'board_button':
      return lane ? t('flows.sum.boardButtonIn', {lane}) : t('flows.sum.boardButton');
    case 'schedule': {
      const at = utcHour(trigger.hour);
      const base = trigger.every === 'week' ? t('flows.sum.weekly', {day: names.weekday?.(trigger.day) ?? String(trigger.day), at}) : t('flows.sum.monthly', {day: trigger.day, at});
      return lane ? `${base} ${t('flows.sum.inLane', {lane})}` : base;
    }
  }
}

export function describeCondition(t: TFunction, c: FlowCondition, names: Names): string {
  switch (c.type) {
    case 'label':
      return t(c.has ? 'flows.cond.hasLabel' : 'flows.cond.notLabel', {label: names.label(c.labelId)});
    case 'member':
      if (c.userId === null) return t(c.has ? 'flows.cond.anyMember' : 'flows.cond.noMember');
      return t(c.has ? 'flows.cond.member' : 'flows.cond.notMember', {name: names.user(c.userId)});
    case 'priority':
      return t(c.is ? 'flows.cond.priority' : 'flows.cond.notPriority', {priority: priority(t, c.priority)});
    case 'due':
      return c.when === 'none' ? t('flows.cond.noDue') : c.when === 'overdue' ? t('flows.cond.overdue') : t('flows.cond.dueWithin', {days: c.days ?? 0});
    case 'done':
      return t(c.done ? 'flows.cond.done' : 'flows.cond.notDone');
  }
}

export function describeAction(t: TFunction, action: FlowAction, names: Names): string {
  switch (action.type) {
    case 'assign':
      return t('flows.sum.assign', {name: names.user(action.userId)});
    case 'unassign':
      return action.userId ? t('flows.sum.unassign', {name: names.user(action.userId)}) : t('flows.sum.unassignAll');
    case 'add_label':
      return t('flows.sum.addLabel', {name: names.label(action.labelId)});
    case 'remove_label':
      return t('flows.sum.removeLabel', {name: names.label(action.labelId)});
    case 'move':
      return t('flows.sum.move', {lane: names.lane(action.laneId)});
    case 'move_board':
      return t('flows.sum.moveBoard');
    case 'comment':
      return t('flows.sum.comment', {text: clip(action.body)});
    case 'notify':
      return action.target === 'user' && action.userId ? t('flows.sum.notifyUser', {name: names.user(action.userId)}) : t('flows.sum.notifyAssignees');
    case 'email':
      if (action.to === 'user' && action.userId) return t('flows.sum.emailUser', {name: names.user(action.userId)});
      return t(action.to === 'watchers' ? 'flows.sum.emailWatchers' : 'flows.sum.emailAssignees');
    case 'set_due':
      if (action.days === null) return t('flows.sum.clearDue');
      return action.hour === null ? t('flows.sum.setDue', {days: action.days}) : t('flows.sum.setDueAt', {days: action.days, at: utcHour(action.hour)});
    case 'set_priority':
      return t('flows.sum.setPriority', {priority: priority(t, action.priority)});
    case 'complete':
      return t(action.done ? 'flows.sum.complete' : 'flows.sum.incomplete');
    case 'archive':
      return t('flows.sum.archive');
    case 'add_checklist':
      return t('flows.sum.addChecklist', {title: clip(action.title)});
    case 'set_field':
      return t(action.value === null ? 'flows.sum.clearField' : 'flows.sum.setField', {field: names.field(action.fieldId)});
  }
}

export function describeFlow(t: TFunction, flow: FlowT, names: Names): string {
  const when = describeTrigger(t, flow, names);
  const conditions = flow.conditions ?? [];
  const cond = conditions.length ? ` ${t('flows.sum.if', {conditions: conditions.map(c => describeCondition(t, c, names)).join(', ')})}` : '';
  return `${when}${cond}: ${flow.actions.map(a => describeAction(t, a, names)).join(', ')}`;
}
