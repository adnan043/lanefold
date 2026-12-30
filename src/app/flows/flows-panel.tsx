import {useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {useI18n, useT} from '../../i18n';
import {useMe} from '../../portal/shared';
import {Badge, Button, EmptyState, LoadingBlock, Menu, Notice, Switch, useConfirm, useToast} from '../../portal/ui';
import {type ApiError, type BoardT, type LaneT} from '../api';
import {useFlowContext} from './context';
import {FlowEditor} from './flow-editor';
import {type FlowInput, type FlowsAnswer, type FlowT} from './logic';
import {flowButtonsQuery, flowsApi, flowsQuery} from './queries';
import {RunLog} from './run-log';
import {describeFlow} from './summary';
import flowsCss from './flows.css?url';
import {loadStyles} from '../styles';

// This module's CSS loads with its chunk, not in the /app host page (styles.ts).
void loadStyles(flowsCss);

/**
 * "Automations" section of the board settings drawer: the board's Flows, each with an on/off switch and an
 * Edit / Delete menu, and a "New automation" button. Board admins whose site role grants `board:flows`
 * (the `manageFlows` ability) only; the server checks both again.
 */
export function FlowsSection({board, lanes, open}: {board: BoardT; lanes: LaneT[]; open: boolean}) {
  const t = useT();
  const {errorMessage} = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const me = useMe();
  // Board admin alone is not enough: the routes also require the site-wide `board:flows` permission.
  const allowed = board.canAdmin && !board.archived && !!me.data?.abilities.manageFlows;
  const query = useQuery({...flowsQuery(board.id), enabled: open && allowed});
  const context = useFlowContext(board.workspaceId, board.id, lanes, query.data, open && allowed);
  const [editing, setEditing] = useState<FlowT | 'new' | null>(null);
  const [logOf, setLogOf] = useState<FlowT | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState('');

  if (!allowed) return null;

  const key = flowsQuery(board.id).queryKey;
  const patchCache = (fn: (data: FlowsAnswer) => FlowsAnswer) => queryClient.setQueryData<FlowsAnswer>(key, old => (old ? fn(old) : old));
  const refresh = () => {
    void queryClient.invalidateQueries({queryKey: key});
    // Buttons on cards and in the board header follow their flows (a new, renamed, turned off or deleted button).
    void queryClient.invalidateQueries({queryKey: flowButtonsQuery(board.id).queryKey});
  };

  const toggle = async (flow: FlowT, enabled: boolean) => {
    setBusyId(flow.id);
    setError('');
    try {
      const saved = await flowsApi.update(flow.id, {enabled});
      patchCache(d => ({...d, items: d.items.map(f => (f.id === flow.id ? saved : f))}));
      refresh(); // the plan count changes when a flow turns on
    } catch (e) {
      setError(errorMessage(e as ApiError));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (flow: FlowT) => {
    setBusyId(flow.id);
    try {
      await flowsApi.remove(flow.id);
      patchCache(d => ({...d, items: d.items.filter(f => f.id !== flow.id)}));
      refresh();
      toast.success(t('flows.deleted'));
    } finally {
      setBusyId(null);
    }
  };

  const save = async (input: FlowInput) => {
    if (editing && editing !== 'new') await flowsApi.update(editing.id, input);
    else await flowsApi.create(board.id, input);
    toast.success(editing === 'new' ? t('flows.created') : t('flows.saved'));
    setEditing(null);
    refresh();
  };

  const data = query.data;
  const atLimit = !!data && data.items.length >= data.limit.boardMax;
  // This month's flow runs are used up (like Trello's command runs): flows can still be made, they run again next month.
  const runsSpent = !!data && data.limit.runsPerMonth !== null && data.limit.runsUsed >= data.limit.runsPerMonth;
  const planOff = !!data && !data.enabled;
  const loadError = query.error as ApiError | null;
  const upgrade = loadError?.code === 'plan_feature';

  return (
    <fieldset className="lf-settings-group" aria-busy={query.isPending || busyId !== null}>
      <legend>{t('flows.title')}</legend>
      <p className="lf-settings-sub">{t('flows.hint')}</p>

      {query.isPending && <LoadingBlock rows={2} />}

      {loadError && (
        <Notice
          tone={upgrade ? 'info' : 'danger'}
          action={
            upgrade ? undefined : (
              <Button variant="secondary" size="sm" pending={query.isFetching} pendingLabel={t('common.loading')} onClick={() => void query.refetch()}>
                {t('common.retry')}
              </Button>
            )
          }>
          {upgrade ? t('flows.planOff') : errorMessage(loadError)}
        </Notice>
      )}

      {data && planOff && <Notice tone="info">{t('flows.planOff')}</Notice>}

      {data && data.enabled && data.items.length === 0 && (
        <EmptyState icon="zap" title={t('flows.empty.title')} action={<Button icon="plus" onClick={() => setEditing('new')}>{t('flows.new')}</Button>}>
          {t('flows.empty.body')}
        </EmptyState>
      )}

      {data && data.items.length > 0 && (
        <>
          <ul className="lf-flow-list">
            {data.items.map(flow => (
              <li key={flow.id} className="lf-flow-row" data-off={flow.enabled ? undefined : ''}>
                <div className="lf-flow-main">
                  <Switch label={flow.name} description={describeFlow(t, flow, context.names)} checked={flow.enabled} disabled={busyId !== null || planOff} pending={busyId === flow.id} onChange={on => void toggle(flow, on)} />
                  {flow.problems.length > 0 && (
                    <div className="lf-flow-problems">
                      {flow.problems.map(code => (
                        <Badge key={code} tone="warning" icon="warning">
                          {t(`flows.problem.${code}` as 'flows.problem.lane_gone', {})}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                <Menu
                  label={t('flows.menu', {name: flow.name})}
                  disabled={busyId !== null}
                  items={[
                    {label: t('flows.edit'), icon: 'pencil', onSelect: () => setEditing(flow)},
                    {label: t('flows.log.open'), icon: 'clock', onSelect: () => setLogOf(flow)},
                    'separator',
                    {
                      label: t('flows.delete'),
                      icon: 'trash',
                      danger: true,
                      onSelect: () => void confirm({title: t('flows.deleteTitle'), body: t('flows.deleteBody', {name: flow.name}), confirmLabel: t('flows.delete'), pendingLabel: t('flows.deleting'), action: () => remove(flow)}),
                    },
                  ]}
                />
              </li>
            ))}
          </ul>
          <div className="lf-flow-foot">
            <p className="lf-settings-sub">{t('flows.runsUsed', {used: data.limit.runsUsed, max: data.limit.runsPerMonth ?? '∞'})}</p>
            <Button variant="secondary" icon="plus" disabled={atLimit || planOff} onClick={() => setEditing('new')}>
              {t('flows.new')}
            </Button>
          </div>
          {atLimit && <p className="lf-settings-sub">{t('flows.limitReached')}</p>}
          {runsSpent && !planOff && <p className="lf-settings-sub">{t('flows.runsSpent')}</p>}
        </>
      )}

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <RunLog flow={logOf} onClose={() => setLogOf(null)} />
      <FlowEditor open={editing !== null} flow={editing && editing !== 'new' ? editing : null} context={context} onClose={() => setEditing(null)} onSave={save} />
    </fieldset>
  );
}
