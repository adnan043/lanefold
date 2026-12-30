import {useInfiniteQuery, useQuery} from '@tanstack/react-query';
import {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

import {useI18n, useT} from '../../i18n';
import type {MessageKey} from '../../i18n/core';
import {Button, Drawer, Field, IconButton, Notice, RadioCards, Select, Switch} from '../../portal/ui';
import {type ApiError} from '../api';
import {boardQuery, boardsQuery} from '../queries';
import {type FlowContext, type Option, weekdayName} from './context';
import {
  ACTION_TYPES,
  ARCHIVED_ACTIONS,
  BODY_MAX,
  CHECKLIST_ITEMS_MAX,
  CONDITION_TYPES,
  type Draft,
  type DraftAction,
  type DraftCondition,
  emptyDraft,
  type ErrorCode,
  type Errors,
  type FlowInput,
  type FlowT,
  draftFromFlow,
  draftToInput,
  firstErrorField,
  LANE_TRIGGERS,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  moveAction,
  newAction,
  newCondition,
  PRIORITIES,
  serverErrors,
  SUBJECT_MAX,
  TRIGGER_KINDS,
  validateDraft,
} from './logic';
import {utcHour} from './summary';

const ERROR_KEY = {
  required: 'flows.err.required',
  too_long: 'flows.err.tooLong',
  invalid: 'flows.err.invalid',
  out_of_range: 'flows.err.outOfRange',
  not_found: 'flows.err.notFound',
  loop: 'flows.err.loop',
  too_many: 'flows.err.tooMany',
  no_actions: 'flows.err.noActions',
  archived_only: 'flows.err.archivedOnly',
} as const satisfies Record<ErrorCode, string>;

/** The words for one field's error: a range or count error names the right range for THAT field. */
function errorText(t: ReturnType<typeof useT>, field: string, code: ErrorCode): string {
  if (code === 'out_of_range') {
    if (field.endsWith('.hour')) return t('flows.err.hour');
    if (field === 'trigger.day') return t('flows.err.day');
    if (/^actions\.\d+\.days$/.test(field)) return t('flows.err.setDueDays');
  }
  if (code === 'too_many') {
    if (field === 'conditions') return t('flows.err.tooManyConditions', {max: MAX_CONDITIONS});
    if (field.endsWith('.items')) return t('flows.err.tooManyItems', {max: CHECKLIST_ITEMS_MAX});
  }
  return t(ERROR_KEY[code], {max: MAX_ACTIONS});
}

/** The options plus the currently chosen value when it is no longer in the list (shown as "missing", never silently dropped). */
function withCurrent(options: Option[], value: string, missing: string): Option[] {
  return !value || options.some(o => o.value === value) ? options : [...options, {value, label: missing}];
}

const fieldId = (name: string) => `flow-${name.replace(/\./g, '-')}`;

/**
 * A UTC slot in the viewer's own zone ("Monday 19:00"), for the hints next to the UTC hour pickers; null when the viewer
 * is on UTC or the hour is not a number. `day`: 1..7 (ISO week day) for a weekly slot, 1..28 for a monthly one. Read on
 * the slot's coming date (`now`), so summer time counts.
 */
export function localSlot(locale: string, timeZone: string, hour: number, day?: {every: 'week' | 'month'; day: number}, now: Date = new Date()): string | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !timeZone || timeZone === 'UTC') return null;
  try {
    const [year, month, today] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
    const slot = (date: number, inMonth = month) => new Date(Date.UTC(year, inMonth, date, hour));
    let date = slot(today);
    if (day?.every === 'week') date = slot(today + ((day.day - (now.getUTCDay() || 7) + 7) % 7));
    else if (day?.every === 'month') date = slot(day.day, day.day < today ? month + 1 : month);
    const time: Intl.DateTimeFormatOptions = {hour: '2-digit', minute: '2-digit', timeZone};
    if (day?.every === 'week') return new Intl.DateTimeFormat(locale, {...time, weekday: 'long'}).format(date);
    const sameDay = new Intl.DateTimeFormat('en-CA', {day: 'numeric', timeZone}).format(date) === String(date.getUTCDate());
    return new Intl.DateTimeFormat(locale, day && !sameDay ? {...time, day: 'numeric'} : time).format(date);
  } catch {
    return null;
  }
}
const HOURS = Array.from({length: 24}, (_, hour) => ({value: String(hour), label: utcHour(hour)}));
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

/**
 * Create / edit one flow in a right Drawer. Rendered in a portal (it is opened from inside the board settings form, and a
 * form must not sit inside a form); its submit never reaches the settings form.
 */
export function FlowEditor({
  open,
  flow,
  context,
  onClose,
  onSave,
}: {
  open: boolean;
  /** `null` = create. */
  flow: FlowT | null;
  context: FlowContext;
  onClose: () => void;
  /** Sends the flow; throws the ApiError when the server refuses (its field errors land on the fields). */
  onSave: (input: FlowInput) => Promise<void>;
}) {
  const t = useT();
  const {errorMessage, locale, timezone} = useI18n();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [errors, setErrors] = useState<Errors>({});
  const [shown, setShown] = useState(false); // errors are shown after the first submit, then live
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setDraft(flow ? draftFromFlow(flow) : emptyDraft());
      setErrors({});
      setShown(false);
      setStatus('');
    }
    wasOpen.current = open;
  }, [open, flow]);

  const update = (patch: Partial<Draft>) => {
    const next = {...draft, ...patch};
    setDraft(next);
    if (shown) setErrors(validateDraft(next));
  };
  const updateAction = (key: number, patch: Partial<DraftAction>) => update({actions: draft.actions.map(a => (a.key === key ? {...a, ...patch} : a))});
  const updateCondition = (key: number, patch: Partial<DraftCondition>) => update({conditions: draft.conditions.map(c => (c.key === key ? {...c, ...patch} : c))});
  const message = (field: string) => (shown && errors[field] ? errorText(t, field, errors[field]!) : undefined);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const found = validateDraft(draft);
    setErrors(found);
    setShown(true);
    const first = firstErrorField(draft, found);
    if (first) {
      document.getElementById(fieldId(first))?.focus();
      return;
    }
    setPending(true);
    setStatus('');
    try {
      await onSave(draftToInput(draft, new Map(context.fields.map(f => [f.id, f.type]))));
    } catch (error) {
      const api = error as ApiError;
      const fromServer = serverErrors(api.fieldCodes);
      if (Object.keys(fromServer).length) {
        setErrors(fromServer);
        setShown(true);
        document.getElementById(fieldId(firstErrorField(draft, fromServer) ?? ''))?.focus();
      }
      setStatus(errorMessage(api));
    } finally {
      setPending(false);
    }
  };

  const missing = t('flows.missing');
  const pick: Picks = {
    lanes: value => withCurrent(context.lanes, value, missing),
    labels: value => withCurrent(context.labels, value, missing),
    people: value => withCurrent(context.people, value, missing),
  };
  const anyLane = (value: string) => [{value: '', label: t('flows.anyLane')}, ...pick.lanes(value)];

  const kind = draft.kind;
  const archivedOnly = kind === 'card_archived';
  const withLocal = (hint: string, local: string | null) => (local ? `${hint} ${t('flows.localTime', {time: local})}` : hint);

  const body = (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!pending}
      title={flow ? t('flows.editTitle') : t('flows.newTitle')}
      description={t('flows.editorHint')}
      onSubmit={event => void submit(event)}
      footer={
        <>
          <Button variant="secondary" disabled={pending} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" pending={pending} pendingLabel={t('common.saving')}>
            {flow ? t('common.save') : t('flows.create')}
          </Button>
        </>
      }>
      <div className="lf-form lf-flow-form">
        <Field id={fieldId('name')} label={t('flows.nameLabel')} error={message('name')}>
          <input value={draft.name} onChange={e => update({name: e.target.value})} dir="auto" autoComplete="off" maxLength={200} placeholder={t('flows.namePlaceholder')} />
        </Field>

        <Switch label={t('flows.statusLabel')} description={t('flows.statusHint')} checked={draft.enabled} onChange={enabled => update({enabled})} />

        <fieldset className="lf-settings-group">
          <legend>{t('flows.when')}</legend>
          <Field id={fieldId('trigger')} label={t('flows.triggerLabel')} hint={t(`flows.trigger.${kind}Hint` as MessageKey)} error={message('trigger')}>
            <Select
              value={kind}
              onChange={e => {
                const next = e.target.value as Draft['kind'];
                update({kind: next, laneId: next === kind ? draft.laneId : '', labelId: '', userId: ''});
              }}
              options={TRIGGER_KINDS.map(k => ({value: k, label: t(`flows.trigger.${k}` as MessageKey)}))}
            />
          </Field>
          {LANE_TRIGGERS.includes(kind) && (
            <Field id={fieldId('trigger.laneId')} label={kind === 'card_moved' ? t('flows.laneInto') : t('flows.laneIn')} error={message('trigger.laneId')}>
              <Select value={draft.laneId} onChange={e => update({laneId: e.target.value})} options={kind === 'card_moved' ? pick.lanes(draft.laneId) : anyLane(draft.laneId)} placeholder={t('flows.pickLane')} />
            </Field>
          )}
          {kind === 'daily_due' && (
            <Field id={fieldId('trigger.dueInDays')} label={t('flows.dueInDays')} hint={t('flows.dueInDaysHint')} error={message('trigger.dueInDays')}>
              <input value={draft.dueInDays} onChange={e => update({dueInDays: e.target.value})} inputMode="numeric" autoComplete="off" maxLength={2} />
            </Field>
          )}
          {kind === 'label_added' && (
            <Field id={fieldId('trigger.labelId')} label={t('flows.label')} error={message('trigger.labelId')}>
              <Select value={draft.labelId} onChange={e => update({labelId: e.target.value})} options={[{value: '', label: t('flows.anyLabel')}, ...pick.labels(draft.labelId)]} />
            </Field>
          )}
          {kind === 'member_added' && (
            <Field id={fieldId('trigger.userId')} label={t('flows.person')} hint={context.peopleLoading ? t('common.loading') : undefined} error={message('trigger.userId')}>
              <Select value={draft.userId} onChange={e => update({userId: e.target.value})} options={[{value: '', label: t('flows.anyone')}, ...pick.people(draft.userId)]} />
            </Field>
          )}
          {kind === 'schedule' && (
            <>
              <Field id={fieldId('trigger.every')} label={t('flows.every')}>
                <Select
                  value={draft.every}
                  onChange={e => update({every: e.target.value as Draft['every'], day: '1'})}
                  options={[
                    {value: 'week', label: t('flows.everyWeek')},
                    {value: 'month', label: t('flows.everyMonth')},
                  ]}
                />
              </Field>
              {draft.every === 'week' ? (
                <Field id={fieldId('trigger.day')} label={t('flows.weekday')} error={message('trigger.day')}>
                  <Select value={draft.day} onChange={e => update({day: e.target.value})} options={WEEKDAYS.map(d => ({value: String(d), label: weekdayName(locale, d)}))} />
                </Field>
              ) : (
                <Field id={fieldId('trigger.day')} label={t('flows.monthDay')} hint={t('flows.monthDayHint')} error={message('trigger.day')}>
                  <input value={draft.day} onChange={e => update({day: e.target.value})} inputMode="numeric" autoComplete="off" maxLength={2} />
                </Field>
              )}
              <Field id={fieldId('trigger.hour')} label={t('flows.hour')} hint={withLocal(t('flows.hourHint'), localSlot(locale, timezone, Number(draft.hour), {every: draft.every, day: Number(draft.day)}))} error={message('trigger.hour')}>
                <Select value={draft.hour} onChange={e => update({hour: e.target.value})} options={HOURS} />
              </Field>
            </>
          )}
          {(kind === 'card_button' || kind === 'board_button') && <p className="lf-settings-sub">{t(kind === 'card_button' ? 'flows.cardButtonNote' : 'flows.boardButtonNote')}</p>}
        </fieldset>

        <fieldset className="lf-settings-group">
          <legend>{t('flows.onlyIf')}</legend>
          <p className="lf-settings-sub">{t('flows.conditionsHint', {max: MAX_CONDITIONS})}</p>
          {message('conditions') && (
            <p className="field-error" id={fieldId('conditions')} role="alert" tabIndex={-1}>
              {message('conditions')}
            </p>
          )}
          {draft.conditions.length > 0 && (
            <ol className="lf-flow-actions">
              {draft.conditions.map((condition, index) => (
                <li key={condition.key} className="lf-flow-action">
                  <div className="lf-flow-action-head">
                    <span className="lf-flow-action-num">{t('flows.conditionN', {n: index + 1})}</span>
                    <IconButton icon="trash" size="sm" label={t('flows.removeCondition', {n: index + 1})} disabled={pending} onClick={() => update({conditions: draft.conditions.filter(c => c.key !== condition.key)})} />
                  </div>
                  <Field id={fieldId(`conditions.${index}.type`)} label={t('flows.conditionType')}>
                    <Select value={condition.type} onChange={e => updateCondition(condition.key, {type: e.target.value as DraftCondition['type']})} options={CONDITION_TYPES.map(type => ({value: type, label: t(`flows.condType.${type}` as MessageKey)}))} />
                  </Field>
                  <ConditionFields condition={condition} index={index} context={context} pick={pick} message={message} onChange={patch => updateCondition(condition.key, patch)} />
                </li>
              ))}
            </ol>
          )}
          <div>
            <Button variant="secondary" icon="plus" disabled={pending || draft.conditions.length >= MAX_CONDITIONS} onClick={() => update({conditions: [...draft.conditions, newCondition()]})}>
              {t('flows.addCondition')}
            </Button>
          </div>
        </fieldset>

        <fieldset className="lf-settings-group" aria-describedby={errors.actions && shown ? fieldId('actions') : undefined}>
          <legend>{t('flows.then')}</legend>
          <p className="lf-settings-sub">{archivedOnly ? t('flows.archivedActionsHint') : t('flows.actionsHint', {max: MAX_ACTIONS})}</p>
          {message('actions') && (
            <p className="field-error" id={fieldId('actions')} role="alert" tabIndex={-1}>
              {message('actions')}
            </p>
          )}
          <ol className="lf-flow-actions">
            {draft.actions.map((action, index) => {
              const types = archivedOnly ? ACTION_TYPES.filter(type => ARCHIVED_ACTIONS.includes(type) || type === action.type) : ACTION_TYPES;
              return (
                <li key={action.key} className="lf-flow-action">
                  <div className="lf-flow-action-head">
                    <span className="lf-flow-action-num">{t('flows.actionN', {n: index + 1})}</span>
                    <span className="lf-flow-action-tools">
                      <IconButton icon="chevron-up" size="sm" label={t('flows.moveUp', {n: index + 1})} disabled={index === 0 || pending} onClick={() => update({actions: moveAction(draft.actions, index, index - 1)})} />
                      <IconButton icon="chevron-down" size="sm" label={t('flows.moveDown', {n: index + 1})} disabled={index === draft.actions.length - 1 || pending} onClick={() => update({actions: moveAction(draft.actions, index, index + 1)})} />
                      <IconButton icon="trash" size="sm" label={t('flows.removeAction', {n: index + 1})} disabled={pending} onClick={() => update({actions: draft.actions.filter(a => a.key !== action.key)})} />
                    </span>
                  </div>
                  <Field id={fieldId(`actions.${index}.type`)} label={t('flows.actionType')} error={message(`actions.${index}.type`)}>
                    <Select value={action.type} onChange={e => updateAction(action.key, {type: e.target.value as DraftAction['type']})} options={types.map(type => ({value: type, label: t(`flows.action.${type}` as MessageKey)}))} />
                  </Field>
                  <ActionFields action={action} index={index} context={context} message={message} onChange={patch => updateAction(action.key, patch)} pick={pick} />
                </li>
              );
            })}
          </ol>
          <div>
            <Button variant="secondary" icon="plus" disabled={pending || draft.actions.length >= MAX_ACTIONS} onClick={() => update({actions: [...draft.actions, newAction(archivedOnly ? 'notify' : 'assign')]})}>
              {t('flows.addAction')}
            </Button>
          </div>
        </fieldset>

        {status && <Notice tone="danger">{status}</Notice>}
      </div>
    </Drawer>
  );
  return typeof document === 'undefined' ? null : createPortal(body, document.body);
}

type Picks = {lanes: (value: string) => Option[]; labels: (value: string) => Option[]; people: (value: string) => Option[]};

function ConditionFields({
  condition: c,
  index,
  context,
  pick,
  message,
  onChange,
}: {
  condition: DraftCondition;
  index: number;
  context: FlowContext;
  pick: Picks;
  message: (field: string) => string | undefined;
  onChange: (patch: Partial<DraftCondition>) => void;
}) {
  const t = useT();
  const at = (field: string) => `conditions.${index}.${field}`;
  const yesNo = (yes: MessageKey, no: MessageKey) => (
    <Field id={fieldId(at('positive'))} label={t('flows.condIs')}>
      <Select
        value={c.positive ? 'yes' : 'no'}
        onChange={e => onChange({positive: e.target.value === 'yes'})}
        options={[
          {value: 'yes', label: t(yes)},
          {value: 'no', label: t(no)},
        ]}
      />
    </Field>
  );
  switch (c.type) {
    case 'label':
      return (
        <>
          <Field id={fieldId(at('labelId'))} label={t('flows.label')} hint={context.labels.length === 0 ? t('flows.noLabels') : undefined} error={message(at('labelId'))}>
            <Select value={c.labelId} onChange={e => onChange({labelId: e.target.value})} options={pick.labels(c.labelId)} placeholder={t('flows.pickLabel')} />
          </Field>
          {yesNo('flows.cond.has', 'flows.cond.hasNot')}
        </>
      );
    case 'member':
      return (
        <>
          <Field id={fieldId(at('userId'))} label={t('flows.person')} hint={context.peopleLoading ? t('common.loading') : undefined} error={message(at('userId'))}>
            <Select value={c.userId} onChange={e => onChange({userId: e.target.value})} options={[{value: '', label: t('flows.anyone')}, ...pick.people(c.userId)]} />
          </Field>
          {yesNo('flows.cond.assigned', 'flows.cond.notAssigned')}
        </>
      );
    case 'priority':
      return (
        <>
          <Field id={fieldId(at('priority'))} label={t('card.priority')}>
            <Select value={c.priority} onChange={e => onChange({priority: e.target.value as DraftCondition['priority']})} options={PRIORITIES.map(p => ({value: p, label: t(`card.priority.${p}` as MessageKey)}))} />
          </Field>
          {yesNo('flows.cond.is', 'flows.cond.isNot')}
        </>
      );
    case 'due':
      return (
        <>
          <Field id={fieldId(at('when'))} label={t('flows.dueDate')}>
            <Select
              value={c.when}
              onChange={e => onChange({when: e.target.value as DraftCondition['when']})}
              options={[
                {value: 'overdue', label: t('flows.due.overdue')},
                {value: 'within', label: t('flows.due.within')},
                {value: 'none', label: t('flows.due.none')},
              ]}
            />
          </Field>
          {c.when === 'within' && (
            <Field id={fieldId(at('days'))} label={t('flows.days')} hint={t('flows.dueInDaysHint')} error={message(at('days'))}>
              <input value={c.days} onChange={e => onChange({days: e.target.value})} inputMode="numeric" autoComplete="off" maxLength={2} />
            </Field>
          )}
        </>
      );
    default:
      return (
        <Field id={fieldId(at('positive'))} label={t('flows.condIs')}>
          <Select
            value={c.positive ? 'yes' : 'no'}
            onChange={e => onChange({positive: e.target.value === 'yes'})}
            options={[
              {value: 'yes', label: t('flows.cond.isDone')},
              {value: 'no', label: t('flows.cond.isNotDone')},
            ]}
          />
        </Field>
      );
  }
}

function ActionFields({
  action,
  index,
  context,
  message,
  onChange,
  pick,
}: {
  action: DraftAction;
  index: number;
  context: FlowContext;
  message: (field: string) => string | undefined;
  onChange: (patch: Partial<DraftAction>) => void;
  pick: Picks;
}) {
  const t = useT();
  const {locale, timezone} = useI18n();
  const dueLocal = (hour: string) => {
    const local = hour.trim() ? localSlot(locale, timezone, Number(hour)) : null;
    return local ? t('flows.localTime', {time: local}) : undefined;
  };
  const at = (field: string) => `actions.${index}.${field}`;
  const person = (extra: Option[] = []) => (
    <Field id={fieldId(at('userId'))} label={t('flows.person')} hint={context.peopleLoading ? t('common.loading') : undefined} error={message(at('userId'))}>
      <Select value={action.userId} onChange={e => onChange({userId: e.target.value})} options={[...extra, ...pick.people(action.userId)]} placeholder={t('flows.pickPerson')} />
    </Field>
  );
  const label = (
    <Field id={fieldId(at('labelId'))} label={t('flows.label')} hint={context.labels.length === 0 ? t('flows.noLabels') : undefined} error={message(at('labelId'))}>
      <Select value={action.labelId} onChange={e => onChange({labelId: e.target.value})} options={pick.labels(action.labelId)} placeholder={t('flows.pickLabel')} />
    </Field>
  );
  switch (action.type) {
    case 'assign':
      return person();
    case 'unassign':
      return person([{value: '', label: t('flows.everyoneAssigned')}]);
    case 'add_label':
    case 'remove_label':
      return label;
    case 'move':
      return (
        <Field id={fieldId(at('laneId'))} label={t('flows.laneTo')} error={message(at('laneId'))}>
          <Select value={action.laneId} onChange={e => onChange({laneId: e.target.value})} options={pick.lanes(action.laneId)} placeholder={t('flows.pickLane')} />
        </Field>
      );
    case 'move_board':
      return <MoveBoardFields action={action} index={index} context={context} message={message} onChange={onChange} />;
    case 'comment':
      return (
        <Field id={fieldId(at('body'))} label={t('flows.commentText')} hint={t('flows.commentHint')} error={message(at('body'))}>
          <textarea value={action.body} onChange={e => onChange({body: e.target.value})} dir="auto" rows={3} maxLength={600} />
        </Field>
      );
    case 'notify':
      return (
        <>
          <RadioCards
            legend={t('flows.notifyWho')}
            name={`flow-notify-${action.key}`}
            value={action.target}
            onChange={target => onChange({target})}
            columns={1}
            options={[
              {value: 'assignees', title: t('flows.notify.assignees')},
              {value: 'user', title: t('flows.notify.user')},
            ]}
          />
          {action.target === 'user' && person()}
        </>
      );
    case 'email':
      return (
        <>
          <RadioCards
            legend={t('flows.emailWho')}
            name={`flow-email-${action.key}`}
            value={action.to}
            onChange={to => onChange({to})}
            columns={1}
            options={[
              {value: 'assignees', title: t('flows.notify.assignees')},
              {value: 'watchers', title: t('flows.email.watchers')},
              {value: 'user', title: t('flows.notify.user')},
            ]}
          />
          {action.to === 'user' && person()}
          <Field id={fieldId(at('subject'))} label={t('flows.emailSubject')} error={message(at('subject'))}>
            <input value={action.subject} onChange={e => onChange({subject: e.target.value})} dir="auto" autoComplete="off" maxLength={SUBJECT_MAX + 20} />
          </Field>
          <Field id={fieldId(at('body'))} label={t('flows.emailBody')} hint={t('flows.emailHint', {max: BODY_MAX})} error={message(at('body'))}>
            <textarea value={action.body} onChange={e => onChange({body: e.target.value})} dir="auto" rows={5} maxLength={BODY_MAX + 100} />
          </Field>
          <p className="lf-settings-sub">{t('flows.emailNote')}</p>
        </>
      );
    case 'set_due':
      return (
        <>
          <Switch label={t('flows.clearDue')} checked={action.clear} onChange={clear => onChange({clear})} />
          {!action.clear && (
            <>
              <Field id={fieldId(at('days'))} label={t('flows.setDueDays')} hint={t('flows.setDueDaysHint')} error={message(at('days'))}>
                <input value={action.days} onChange={e => onChange({days: e.target.value})} inputMode="numeric" autoComplete="off" maxLength={3} />
              </Field>
              <Field id={fieldId(at('hour'))} label={t('flows.dueHour')} hint={dueLocal(action.hour)} error={message(at('hour'))}>
                <Select value={action.hour} onChange={e => onChange({hour: e.target.value})} options={[{value: '', label: t('flows.noTime')}, ...HOURS]} />
              </Field>
            </>
          )}
        </>
      );
    case 'set_priority':
      return (
        <Field id={fieldId(at('priority'))} label={t('card.priority')}>
          <Select value={action.priority} onChange={e => onChange({priority: e.target.value as DraftAction['priority']})} options={PRIORITIES.map(p => ({value: p, label: t(`card.priority.${p}` as MessageKey)}))} />
        </Field>
      );
    case 'complete':
      return (
        <Field id={fieldId(at('done'))} label={t('flows.markAs')}>
          <Select
            value={action.done ? 'yes' : 'no'}
            onChange={e => onChange({done: e.target.value === 'yes'})}
            options={[
              {value: 'yes', label: t('flows.cond.isDone')},
              {value: 'no', label: t('flows.cond.isNotDone')},
            ]}
          />
        </Field>
      );
    case 'archive':
      return <p className="lf-settings-sub">{t('flows.archiveNote')}</p>;
    case 'add_checklist':
      return (
        <>
          <Field id={fieldId(at('title'))} label={t('flows.checklistTitle')} error={message(at('title'))}>
            <input value={action.title} onChange={e => onChange({title: e.target.value})} dir="auto" autoComplete="off" maxLength={120} />
          </Field>
          <Field id={fieldId(at('items'))} label={t('flows.checklistItems')} hint={t('flows.checklistItemsHint', {max: CHECKLIST_ITEMS_MAX})} error={message(at('items'))} optional>
            <textarea value={action.items} onChange={e => onChange({items: e.target.value})} dir="auto" rows={4} />
          </Field>
        </>
      );
    case 'set_field':
      return <SetFieldFields action={action} index={index} context={context} message={message} onChange={onChange} />;
  }
}

/** A custom field of this board and its value, by the field's type; the empty choice clears the field. */
function SetFieldFields({
  action,
  index,
  context,
  message,
  onChange,
}: {
  action: DraftAction;
  index: number;
  context: FlowContext;
  message: (field: string) => string | undefined;
  onChange: (patch: Partial<DraftAction>) => void;
}) {
  const t = useT();
  const at = (field: string) => `actions.${index}.${field}`;
  const field = context.fields.find(f => String(f.id) === action.fieldId);
  const fieldOptions = withCurrent(
    context.fields.map(f => ({value: String(f.id), label: f.name})),
    action.fieldId,
    t('flows.missing')
  );
  const clear = {value: '', label: t('flows.clearField')};
  return (
    <>
      <Field id={fieldId(at('fieldId'))} label={t('flows.field')} hint={context.fields.length === 0 ? t('flows.noFields') : undefined} error={message(at('fieldId'))}>
        <Select value={action.fieldId} onChange={e => onChange({fieldId: e.target.value, value: ''})} options={fieldOptions} placeholder={t('flows.pickField')} />
      </Field>
      {field && (
        <Field id={fieldId(at('value'))} label={t('flows.fieldValue')} hint={field.type === 'text' || field.type === 'number' ? t('flows.fieldValueHint') : undefined} error={message(at('value'))}>
          {field.type === 'checkbox' ? (
            <Select
              value={action.value}
              onChange={e => onChange({value: e.target.value})}
              options={[clear, {value: 'true', label: t('flows.checked')}, {value: 'false', label: t('flows.unchecked')}]}
            />
          ) : field.type === 'dropdown' ? (
            <Select value={action.value} onChange={e => onChange({value: e.target.value})} options={[clear, ...withCurrent(field.options.map(o => ({value: String(o.id), label: o.name})), action.value, t('flows.missing'))]} />
          ) : (
            <input value={action.value} onChange={e => onChange({value: e.target.value})} dir="auto" autoComplete="off" inputMode={field.type === 'number' ? 'decimal' : undefined} maxLength={220} />
          )}
        </Field>
      )}
    </>
  );
}

/** Another board of the workspace and one of its open lists (the board list and that board's lanes, from the cached reads). */
function MoveBoardFields({
  action,
  index,
  context,
  message,
  onChange,
}: {
  action: DraftAction;
  index: number;
  context: FlowContext;
  message: (field: string) => string | undefined;
  onChange: (patch: Partial<DraftAction>) => void;
}) {
  const t = useT();
  const at = (field: string) => `actions.${index}.${field}`;
  const list = useInfiniteQuery(boardsQuery(context.workspaceId));
  const boardId = Number(action.boardId) || 0;
  const target = useQuery({...boardQuery(boardId), enabled: boardId > 0});
  const boards = useMemo(() => (list.data?.pages.flatMap(p => p.items) ?? []).filter(b => b.id !== context.boardId), [list.data, context.boardId]);
  const lanes = useMemo(() => (target.data?.lanes ?? []).filter(l => !l.archived && l.id > 0), [target.data]);
  const missing = t('flows.missing');
  const viewOnly = target.data !== undefined && (!target.data.board.canWrite || target.data.board.archived);
  return (
    <>
      <Field id={fieldId(at('boardId'))} label={t('flows.board')} hint={list.isPending ? t('common.loading') : list.hasNextPage ? t('card.moveBoardsMore') : boards.length === 0 ? t('flows.noOtherBoards') : undefined} error={message(at('boardId'))}>
        <Select value={action.boardId} onChange={e => onChange({boardId: e.target.value, laneId: ''})} options={withCurrent(boards.map(b => ({value: String(b.id), label: b.name})), action.boardId, missing)} placeholder={t('flows.pickBoard')} />
      </Field>
      {boardId > 0 && (
        <Field
          id={fieldId(at('laneId'))}
          label={t('flows.laneTo')}
          hint={target.isPending ? t('card.moveLanesLoading') : undefined}
          error={message(at('laneId')) ?? (target.isError ? t('card.moveLanesFailed') : viewOnly ? t('card.moveBoardViewOnly') : undefined)}>
          <Select value={action.laneId} onChange={e => onChange({laneId: e.target.value})} disabled={target.isPending} options={withCurrent(lanes.map(l => ({value: String(l.id), label: l.name})), action.laneId, missing)} placeholder={t('flows.pickLane')} />
        </Field>
      )}
      <p className="lf-settings-sub">{t('flows.moveBoardNote')}</p>
    </>
  );
}
