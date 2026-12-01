import {describe, expect, it} from 'vitest';

import {blockerAction, canEndPlanNow, hasMoreMembers, isCapped} from '../src/app/settings/account-logic';

describe('account deletion preflight rules', () => {
  it('restores an archived workspace first, whatever the reason', () => {
    for (const reason of ['last_workspace_owner', 'paid_workspace'] as const) {
      expect(blockerAction({reason, archived: true})).toBe('restore');
    }
  });
  it('maps each reason to its fix', () => {
    expect(blockerAction({reason: 'last_workspace_owner', archived: false})).toBe('handover');
    expect(blockerAction({reason: 'paid_workspace', archived: false})).toBe('plan');
  });
  it('offers "End plan now" only to the sole member of a paid, open workspace', () => {
    expect(canEndPlanNow({reason: 'paid_workspace', archived: false, otherMembers: 0})).toBe(true);
    expect(canEndPlanNow({reason: 'paid_workspace', archived: false, otherMembers: 2})).toBe(false);
    expect(canEndPlanNow({reason: 'paid_workspace', archived: true, otherMembers: 0})).toBe(false);
    expect(canEndPlanNow({reason: 'last_workspace_owner', archived: false, otherMembers: 0})).toBe(false);
  });
  it('detects a capped count and extra members', () => {
    expect(isCapped(1000, 1000)).toBe(true);
    expect(isCapped(999, 1000)).toBe(false);
    expect(hasMoreMembers(6, 5)).toBe(true);
    expect(hasMoreMembers(3, 3)).toBe(false);
  });
});
