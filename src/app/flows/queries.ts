import {queryOptions} from '@tanstack/react-query';

import {call} from '../api';
import type {ButtonsAnswer, FlowInput, FlowsAnswer, FlowT, RunResult, RunRow} from './logic';

/** The Flows thin api layer (docs/product/flows-api.md). Reads are `queryOptions`; the writes are plain calls. */
export const flowsQuery = (boardId: number) =>
  queryOptions({
    queryKey: ['flows', boardId],
    queryFn: () => call<FlowsAnswer>('GET', `/boards/${boardId}/flows`),
    staleTime: 30_000,
  });

/** A flow's last 50 runs (board admins; the Run log drawer). */
export const flowRunsQuery = (flowId: number) =>
  queryOptions({
    queryKey: ['flow-runs', flowId],
    queryFn: () => call<{items: RunRow[]}>('GET', `/flows/${flowId}/runs`).then(r => r.items),
    staleTime: 10_000,
  });

/** The board's enabled card and board buttons (anyone who can write on the board). */
export const flowButtonsQuery = (boardId: number) =>
  queryOptions({
    queryKey: ['flow-buttons', boardId],
    queryFn: () => call<ButtonsAnswer>('GET', `/boards/${boardId}/buttons`),
    staleTime: 60_000,
  });

export const flowsApi = {
  create: (boardId: number, input: FlowInput) => call<{flow: FlowT}>('POST', `/boards/${boardId}/flows`, input).then(r => r.flow),
  update: (id: number, patch: Partial<FlowInput>) => call<{flow: FlowT}>('PATCH', `/flows/${id}`, patch).then(r => r.flow),
  remove: (id: number) => call<{ok: true}>('DELETE', `/flows/${id}`),
  /** A card button on one card: the run's result. */
  pressCard: (flowId: number, cardId: number) => call<RunResult>('POST', `/flows/${flowId}/run`, {cardId}),
  /** A board button: how many cards it will run on (the run itself happens in the background). */
  pressBoard: (flowId: number) => call<{queued: number}>('POST', `/flows/${flowId}/run`, {}),
};
