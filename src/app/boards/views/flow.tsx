import {useQuery} from '@tanstack/react-query';
import {useId, useState} from 'react';

import {useI18n, useT} from '../../../i18n';
import {browserTimezone} from '../../../i18n/format';
import {DEFAULT_FLOW_WINDOW, FLOW_WINDOWS, type FlowMetrics, type FlowWindow, type TimeSummary} from '../../../lib/flow-metrics';
import {BarChart, Button, buttonClass, Icon, LoadingBlock, Notice, SegmentedControl} from '../../../portal/ui';
import {todayISO} from '../../../portal/ui/date';
import {ApiError, call} from '../../api';
import {Link} from '../../nav';
import {billingQuery, upgradeOffered} from '../../settings/billing-query';
import {useWorkspace} from '../../workspace';
import {loadStyles} from '../../styles';
import {areaPaths, axisTicks, histogramRows, stackFlow} from './flow-logic';
import flowCss from './flow.css?url';

// This module's CSS loads with its chunk (styles.ts).
void loadStyles(flowCss);

const HEX = /^#[0-9a-fA-F]{6}$/;
/** A list's own colour for its band and swatch, through the CSSOM (the CSP blocks style="" attributes). */
const tint = (color: string | null) => (el: Element | null) => {
  if (!(el instanceof HTMLElement || el instanceof SVGElement)) return;
  if (color && HEX.test(color)) el.style.setProperty('--series', color);
  else el.style.removeProperty('--series');
};

const W = 600;
const H = 200;

type Props = {boardId: number; workspaceId: number};

/**
 * The Flow section of the Dashboard view (roadmap item 17, docs/product/features/flow-metrics.md): the cumulative flow
 * of the board's lists and the cycle and lead times of the cards completed in the chosen window, from
 * `GET /boards/:id/metrics`. Pro and Team: a Free workspace gets the locked state (the server computed nothing).
 */
export function FlowSection({boardId, workspaceId}: Props) {
  const t = useT();
  const {errorMessage} = useI18n();
  const [range, setRange] = useState<FlowWindow>(DEFAULT_FLOW_WINDOW);
  const today = todayISO();
  const tz = browserTimezone();
  const query = useQuery({
    queryKey: ['board-metrics', boardId, range, today, tz],
    queryFn: () => call<FlowMetrics>('GET', `/boards/${boardId}/metrics?window=${range}&today=${today}&tz=${encodeURIComponent(tz)}`),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });
  const locked = query.error instanceof ApiError && query.error.code === 'plan_feature';

  return (
    <section className="lf-dpanel lf-fm" aria-labelledby="lf-fm-h">
      <div className="lf-dpanel-head lf-fm-head">
        <h3 id="lf-fm-h" className="lf-dpanel-h">{t('views.fm.title')}</h3>
        {!locked && (
          <SegmentedControl
            label={t('views.fm.window')}
            value={String(range) as `${FlowWindow}`}
            onChange={v => setRange(Number(v) as FlowWindow)}
            options={FLOW_WINDOWS.map(w => ({value: String(w) as `${FlowWindow}`, label: t('views.fm.lastDays', {n: w})}))}
          />
        )}
      </div>
      {locked ? (
        <FlowLocked workspaceId={workspaceId} />
      ) : query.isPending ? (
        <LoadingBlock rows={4} />
      ) : query.isError ? (
        <Notice tone="danger" action={<Button size="sm" variant="secondary" icon="refresh" onClick={() => void query.refetch()}>{t('common.retry')}</Button>}>
          {query.error instanceof ApiError ? errorMessage(query.error) : t('views.fm.error')}
        </Notice>
      ) : query.data.lanes.length === 0 ? (
        <p className="lf-dpanel-note">{t('views.fm.noLists')}</p>
      ) : (
        <>
          <CumulativeFlow data={query.data} />
          <div className="lf-fm-times">
            <Times
              title={t('views.fm.cycle')}
              hint={t('views.fm.cycleHint', {list: query.data.lanes[0]!.name})}
              summary={query.data.cycle}
              extra={query.data.cycle.skipped > 0 ? t('views.fm.skipped', {n: query.data.cycle.skipped, list: query.data.lanes[0]!.name}) : null}
            />
            <Times title={t('views.fm.lead')} hint={t('views.fm.leadHint')} summary={query.data.lead} extra={null} />
          </div>
          {query.data.capped && <p className="lf-dpanel-note">{t('views.fm.capped')}</p>}
          <p className="lf-dpanel-note">{t('views.fm.updated')}</p>
        </>
      )}
    </section>
  );
}

/** Not on this plan: what it would show, and what unlocks it ("See plans" only for owners and admins, REQ-8). */
function FlowLocked({workspaceId}: {workspaceId: number}) {
  const t = useT();
  const {workspaces} = useWorkspace();
  const role = workspaces?.find(w => w.id === workspaceId)?.role;
  const member = role !== undefined;
  const manager = role === 'owner' || role === 'admin';
  const billing = useQuery({...billingQuery(workspaceId), enabled: member});
  const offered = upgradeOffered(billing.data);
  return (
    <div className="lf-fm-locked">
      <span className="lf-fm-lock" aria-hidden="true">
        <Icon name="lock" size={20} />
      </span>
      <h4>{t('views.fm.lockedTitle')}</h4>
      <p>{t('views.fm.lockedBody')}</p>
      {offered && manager && (
        <Link to="/settings/billing" className={buttonClass()}>
          {t('plan.seePlans')}
        </Link>
      )}
      {offered && !manager && <p>{t('billing.adminOnly')}</p>}
    </div>
  );
}

/** The cumulative flow diagram: stacked bands (Completed at the bottom, the first list on top), a legend and the numbers as a table. */
function CumulativeFlow({data}: {data: FlowMetrics}) {
  const t = useT();
  const {formatDate} = useI18n();
  const tableId = useId();
  const [table, setTable] = useState(false);
  const day = (iso: string) => formatDate(`${iso}T00:00:00Z`, {month: 'short', day: 'numeric', timeZone: 'UTC'});
  const counts = new Map(data.cfd.series.map(s => [s.laneId, s.counts]));
  const last = data.days.length - 1;
  // Board order for the legend and the table; reversed for the stack, so the first list sits on top.
  const lanes = data.lanes.map((l, i) => ({...l, index: i, counts: counts.get(l.id) ?? []}));
  const stacked = stackFlow([{key: 'done', counts: data.cfd.done}, ...[...lanes].reverse().map(l => ({key: String(l.id), counts: l.counts}))]);
  const paths = areaPaths(stacked, W, H);
  const byKey = new Map(lanes.map(l => [String(l.id), l]));
  const summary = [...lanes.map(l => `${l.name} ${l.counts[last] ?? 0}`), `${t('views.fm.completed')} ${data.cfd.done[last] ?? 0}`].join(', ');

  return (
    <div className="lf-cfd">
      <div className="lf-fm-subhead">
        <h4 className="lf-fm-h4">{t('views.fm.cfd')}</h4>
        <Button size="sm" variant="ghost" icon="list" aria-expanded={table} aria-controls={tableId} onClick={() => setTable(v => !v)}>
          {table ? t('views.fm.hideTable') : t('views.fm.showTable')}
        </Button>
      </div>
      <p className="lf-dpanel-note">{t('views.fm.cfdHint', {date: day(data.from)})}</p>
      <div className="lf-cfd-plot">
        <span className="lf-cfd-max" aria-hidden="true">{stacked.max}</span>
        <svg className="lf-cfd-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('views.fm.cfdLabel', {n: data.days.length, summary})}>
          {paths.map(p => {
            const lane = byKey.get(p.key);
            return lane ? (
              <path key={p.key} className="lf-cfd-band" data-i={lane.index % 8} data-colored={lane.color ? '' : undefined} ref={tint(lane.color)} d={p.d} />
            ) : (
              <path key={p.key} className="lf-cfd-band lf-cfd-done" d={p.d} />
            );
          })}
        </svg>
        <div className="lf-cfd-x" aria-hidden="true">
          {axisTicks(data.days.length).map(i => (
            <span key={i}>{day(data.days[i]!)}</span>
          ))}
        </div>
      </div>
      <ul className="lf-cfd-legend">
        {lanes.map(l => (
          <li key={l.id}>
            <span className="lf-cfd-swatch" data-i={l.index % 8} data-colored={l.color ? '' : undefined} ref={tint(l.color)} aria-hidden="true" />
            <span className="lf-cfd-name" dir="auto">{l.name}</span>
            <span className="lf-cfd-n">{l.counts[last] ?? 0}</span>
          </li>
        ))}
        <li>
          <span className="lf-cfd-swatch lf-cfd-done" aria-hidden="true" />
          <span className="lf-cfd-name">{t('views.fm.completed')}</span>
          <span className="lf-cfd-n">{data.cfd.done[last] ?? 0}</span>
        </li>
      </ul>
      {table && (
        <div className="lf-cfd-table" id={tableId}>
          <table className="lf-ppl">
            <caption className="visually-hidden">{t('views.fm.cfd')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('views.fm.day')}</th>
                {lanes.map(l => (
                  <th key={l.id} scope="col" className="lf-ppl-n" dir="auto">{l.name}</th>
                ))}
                <th scope="col" className="lf-ppl-n">{t('views.fm.completed')}</th>
              </tr>
            </thead>
            <tbody>
              {data.days.map((d, i) => (
                <tr key={d}>
                  <th scope="row">{day(d)}</th>
                  {lanes.map(l => (
                    <td key={l.id} className="lf-ppl-n">{l.counts[i] ?? 0}</td>
                  ))}
                  <td className="lf-ppl-n">{data.cfd.done[i] ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** One time measure: median, 85th percentile and count (days, one decimal), and how the cards spread over days. */
function Times({title, hint, summary, extra}: {title: string; hint: string; summary: TimeSummary; extra: string | null}) {
  const t = useT();
  const {formatNumber} = useI18n();
  const days = (v: number | null) => (v === null ? '–' : formatNumber(v, {minimumFractionDigits: 1, maximumFractionDigits: 1}));
  const bars = histogramRows(summary.histogram).map(r => ({
    label: r.to === null ? t('views.fm.bucketLast', {from: r.from}) : t('views.fm.bucket', {from: r.from, to: r.to}),
    value: r.count,
  }));
  return (
    <div className="lf-fm-time">
      <h4 className="lf-fm-h4">{title}</h4>
      <p className="lf-dpanel-note">{hint}</p>
      <dl className="lf-ds-list">
        <div className="lf-ds-row">
          <dt>{t('views.fm.median')}</dt>
          <dd><span className="lf-ds-num">{days(summary.median)}</span></dd>
        </div>
        <div className="lf-ds-row">
          <dt>{t('views.fm.p85')}</dt>
          <dd><span className="lf-ds-num">{days(summary.p85)}</span></dd>
        </div>
        <div className="lf-ds-row">
          <dt>{t('views.fm.cards')}</dt>
          <dd><span className="lf-ds-num">{summary.count}</span></dd>
        </div>
      </dl>
      {summary.count === 0 ? (
        <p className="lf-dpanel-note">{t('views.fm.noneDone')}</p>
      ) : (
        <BarChart data={bars} label={t('views.fm.histLabel', {metric: title})} />
      )}
      {extra && <p className="lf-dpanel-note">{extra}</p>}
    </div>
  );
}
