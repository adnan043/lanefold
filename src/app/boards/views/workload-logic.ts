/** Pure logic of the Workload view: no React, no network (tests/workload-logic.test.ts). Wire shape: src/server/routes/board-workload.ts. */

export type WorkloadLane = {id: number; name: string};
export type WorkloadTotals = {open: number; overdue: number; dueSoon: number; estimateMinutes: number; lanes: {laneId: number; count: number}[]};
export type WorkloadPerson = WorkloadTotals & {id: number; name: string};
export type WorkloadData = {lanes: WorkloadLane[]; people: WorkloadPerson[]; unassigned: WorkloadTotals | null; truncated: boolean};

/** The rows of the heat map: the people, then the unassigned row when there is one. */
const rowsOf = (data: Pick<WorkloadData, 'people' | 'unassigned'>): WorkloadTotals[] => [...data.people, ...(data.unassigned ? [data.unassigned] : [])];

/** The fullest cell (one person, one list) of the heat map: at least 1, so an empty board never divides by zero. */
export const heatMax = (data: Pick<WorkloadData, 'people' | 'unassigned'>): number =>
  Math.max(1, ...rowsOf(data).flatMap(r => r.lanes.map(l => l.count)));

/** A cell's shade: 0 for none, then 1 to 4 in even steps of the fullest cell. */
export function heatLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4))) as 1 | 2 | 3 | 4;
}

/** The lists that get a column: those where someone (or nobody) has an open card, in the board's list order. */
export function shownLanes(data: Pick<WorkloadData, 'lanes' | 'people' | 'unassigned'>): WorkloadLane[] {
  const used = new Set(rowsOf(data).flatMap(r => r.lanes.filter(l => l.count > 0).map(l => l.laneId)));
  return data.lanes.filter(l => used.has(l.id));
}

/** Estimate as whole hours and leftover minutes (the view formats them with its own words). */
export function splitEstimate(minutes: number): {hours: number; minutes: number} {
  const m = Math.max(0, Math.round(minutes));
  return {hours: Math.floor(m / 60), minutes: m % 60};
}

/** Filtering the board to one person keeps the other criteria and replaces the member choice. */
export function filterToPerson<F extends {memberIds?: number[]}>(filter: F, userId: number): F {
  return {...filter, memberIds: [userId]};
}
