import {queryOptions} from '@tanstack/react-query';

import {call} from '../api';

export type Plan = {
  plan: string;
  rank: number;
  /** null = unlimited. */
  maxMembers: number | null;
  maxBoards: number | null;
  maxFileBytes: number;
  flowRunsPerMonth: number | null;
  auditLog: boolean;
  purchasable: boolean;
};
/** `GET /site-api/workspaces/:id/billing` (`src/server/routes/billing.ts`). */
export type WorkspaceBilling = {
  workspace: {id: number; name: string; plan: string};
  entitlements: {
    plan: string;
    limits: {maxMembers: number; maxBoards: number; maxFileBytes: number; flowRunsPerMonth: number | null};
    unlimited: {members: boolean; boards: boolean; flowRuns: boolean};
    usage: {members: number; boards: number; flowRuns: number};
    features: {auditLog: boolean};
    readOnly: boolean;
    inGrace: boolean;
    graceUntil: string | null;
    upgradeUi: boolean;
    /** PAID and a bigger plan has a price key. */
    upgradeAvailable?: boolean;
  };
  plans: Plan[];
  /** REQ-8: false = nothing bigger can be bought right now: no upgrade prompt, no "Change plan". */
  upgradeAvailable?: boolean;
  canManage: boolean;
  payments: {ready: boolean; mode: 'test' | 'live'} | null;
};

export const billingQuery = (id: number) =>
  queryOptions({queryKey: ['billing', 'app', id], queryFn: () => call<WorkspaceBilling>('GET', `/workspaces/${id}/billing`), staleTime: 30_000});

/** Show upgrade prompts ("See plans", "Change plan") only when the pricing UI is on AND a bigger plan can be bought now. */
export const upgradeOffered = (data: Pick<WorkspaceBilling, 'entitlements' | 'upgradeAvailable'> | undefined | null): boolean =>
  !!data && data.entitlements.upgradeUi && data.upgradeAvailable !== false && data.entitlements.upgradeAvailable !== false;

/** How full a limit is: from 90% it warns, at the limit it is red (the same moment the server starts refusing). */
export const usageTone = (used: number, limit: number | null): 'ok' | 'warning' | 'danger' =>
  limit === null || limit <= 0 ? (limit === 0 && used > 0 ? 'danger' : 'ok') : used >= limit ? 'danger' : used / limit >= 0.9 ? 'warning' : 'ok';
