/** Pure rules of the account-deletion preflight screen (`account.tsx`). */
export type BlockerReason = 'last_workspace_owner' | 'workspace_has_guests' | 'paid_workspace' | 'paying_subscription';
export type BlockerAction = 'restore' | 'handover' | 'guests' | 'plan' | 'subscription';

/**
 * The one fix to offer. A plan they pay for is cancelled in place (POST /memberships/:id/cancel, at period end),
 * archived workspace or not. Otherwise an archived workspace must be restored first; else by reason.
 */
export function blockerAction(b: {reason: BlockerReason; archived: boolean}): BlockerAction {
  if (b.reason === 'paying_subscription') return 'subscription';
  if (b.archived) return 'restore';
  if (b.reason === 'last_workspace_owner') return 'handover';
  return b.reason === 'workspace_has_guests' ? 'guests' : 'plan';
}

/**
 * "End plan now" (`POST /workspaces/:id/billing/end-now`): only for a paid workspace whose ONLY member is this person
 * and that is not archived (restore comes first). The server checks again (409 `not_alone`, 403 for a non-owner).
 */
export const canEndPlanNow = (b: {reason: BlockerReason; archived: boolean; otherMembers: number}) =>
  b.reason === 'paid_workspace' && !b.archived && b.otherMembers === 0;

/** True when a capped server count hit its cap, so the screen shows "1,000+". */
export const isCapped = (n: number, cap: number) => n >= cap;

/** Other members beyond the named candidates: the screen links to Members for them. */
export const hasMoreMembers = (otherMembers: number, candidates: number) => otherMembers > candidates;

/** A stable list key: one blocker per workspace, except paying_subscription (one per subscription, workspace optional). */
export const blockerKey = (b: {reason: BlockerReason; workspaceId: number | null; subscriptionId?: string | null}) =>
  b.reason === 'paying_subscription' ? `sub:${b.subscriptionId ?? ''}` : `ws:${b.workspaceId ?? ''}`;
