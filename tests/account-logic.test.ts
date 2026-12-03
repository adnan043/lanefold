import {describe, expect, it} from 'vitest';

import {blockerAction, blockerKey, canEndPlanNow, fillExportPages, hasMoreMembers, isCapped} from '../src/app/settings/account-logic';

describe('account deletion preflight rules', () => {
  it('restores an archived workspace first, whatever the workspace reason', () => {
    for (const reason of ['last_workspace_owner', 'workspace_has_guests', 'paid_workspace'] as const) {
      expect(blockerAction({reason, archived: true})).toBe('restore');
    }
  });
  it('maps each reason to its fix', () => {
    expect(blockerAction({reason: 'last_workspace_owner', archived: false})).toBe('handover');
    expect(blockerAction({reason: 'workspace_has_guests', archived: false})).toBe('guests');
    expect(blockerAction({reason: 'paid_workspace', archived: false})).toBe('plan');
  });
  it('a plan they pay for is cancelled in place, even for an archived workspace (REQ-2)', () => {
    expect(blockerAction({reason: 'paying_subscription', archived: false})).toBe('subscription');
    expect(blockerAction({reason: 'paying_subscription', archived: true})).toBe('subscription');
  });
  it('offers "End plan now" only to the sole member of a paid, open workspace', () => {
    expect(canEndPlanNow({reason: 'paid_workspace', archived: false, otherMembers: 0})).toBe(true);
    expect(canEndPlanNow({reason: 'paid_workspace', archived: false, otherMembers: 2})).toBe(false);
    expect(canEndPlanNow({reason: 'paid_workspace', archived: true, otherMembers: 0})).toBe(false);
    expect(canEndPlanNow({reason: 'last_workspace_owner', archived: false, otherMembers: 0})).toBe(false);
    expect(canEndPlanNow({reason: 'paying_subscription', archived: false, otherMembers: 0})).toBe(false);
    expect(canEndPlanNow({reason: 'workspace_has_guests', archived: false, otherMembers: 0})).toBe(false);
  });
  it('keys a workspace blocker and a subscription blocker of the same workspace apart', () => {
    expect(blockerKey({reason: 'last_workspace_owner', workspaceId: 7})).toBe('ws:7');
    expect(blockerKey({reason: 'paying_subscription', workspaceId: 7, subscriptionId: 'sub_1'})).toBe('sub:sub_1');
    expect(blockerKey({reason: 'paying_subscription', workspaceId: null, subscriptionId: 'sub_2'})).toBe('sub:sub_2');
  });
  it('detects a capped count and extra members', () => {
    expect(isCapped(1000, 1000)).toBe(true);
    expect(isCapped(999, 1000)).toBe(false);
    expect(hasMoreMembers(6, 5)).toBe(true);
    expect(hasMoreMembers(3, 3)).toBe(false);
  });
});

describe('data export: every page into one file (PRIV-1 / DATA-5)', () => {
  const pageOf = (from: number, n: number, next: string | null) => ({items: Array.from({length: n}, (_, i) => from - i), truncated: next !== null, nextBefore: next});

  it('walks each cut list to its end and leaves complete lists and other keys alone', async () => {
    const data: Record<string, unknown> = {
      account: {id: 1},
      comments: pageOf(100, 2, '99'),
      cards: pageOf(5, 1, null),
    };
    const seen: string[] = [];
    const out = await fillExportPages(data, async (list, before) => {
      seen.push(`${list}<${before}`);
      return before === '99' ? pageOf(98, 2, '97') : pageOf(96, 1, null);
    });
    expect(seen).toEqual(['comments<99', 'comments<97']);
    expect(out).toEqual({pages: 2, complete: true});
    expect(data.comments).toEqual({items: [100, 99, 98, 97, 96], truncated: false, nextBefore: null});
    expect(data.account).toEqual({id: 1});
  });

  it('stops at the page budget or a failed page, and the cut list says so', async () => {
    const data: Record<string, unknown> = {messages: pageOf(10, 1, '10')};
    const out = await fillExportPages(data, async (_l, before) => pageOf(Number(before) - 1, 1, String(Number(before) - 1)), 3);
    expect(out).toEqual({pages: 3, complete: false});
    expect(data.messages).toMatchObject({truncated: true, nextBefore: '7'});

    const failing: Record<string, unknown> = {messages: pageOf(10, 1, '10')};
    const res = await fillExportPages(failing, async () => {
      throw new Error('429');
    });
    expect(res).toEqual({pages: 0, complete: false});
    expect(failing.messages).toMatchObject({truncated: true, nextBefore: '10'});
  });
});
