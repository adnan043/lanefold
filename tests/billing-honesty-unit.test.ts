import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * Audit 2026-12-03, fix group 1.5 (billing honesty), without a database:
 *   REQ-1  on the live site with the payment catalogue in test mode, nothing is offered and nothing is "on sale";
 *   REQ-6  a stranger's "Request access" screen says to ask for an invite link, never "sent".
 */

const env = vi.hoisted(() => ({production: false, catalogue: {ok: true, data: {ready: true, mode: 'test', prices: []}} as unknown, calls: 0}));

vi.mock('../src/platform/config', async importOriginal => {
  const original = await importOriginal<typeof import('../src/platform/config')>();
  return {
    config: new Proxy(original.config, {
      get: (target, key, receiver) =>
        key === 'production' ? env.production : key === 'siteUrl' ? 'https://example.test' : Reflect.get(target, key, receiver),
    }),
  };
});
vi.mock('../src/platform/payments', async importOriginal => {
  const original = await importOriginal<typeof import('../src/platform/payments')>();
  return {
    ...original,
    listPrices: async () => {
      env.calls += 1;
      if (env.catalogue instanceof Error) throw env.catalogue;
      return env.catalogue;
    },
  };
});

import {planOffer} from '../src/server/routes/billing';
import {plansOnSale, resetSaleStateForTests, saleState, saleStateOf} from '../src/server/plans-on-sale';

const PLANS = [
  {plan: 'free', rank: 0, priceKey: ''},
  {plan: 'pro', rank: 1, priceKey: 'pro-monthly'},
  {plan: 'team', rank: 2, priceKey: 'team-monthly'},
];
const catalogue = (mode: 'test' | 'live', ready = true) => ({ready, mode, keys: new Set(['pro-monthly', 'team-monthly'])});

describe('REQ-1: upgradeAvailable on the live site while payments are in test mode', () => {
  it('production + test-mode catalogue: no upgrade, no plan purchasable', () => {
    const offer = planOffer({plans: PLANS, current: 'free', entitled: true, catalogue: catalogue('test'), production: true});
    expect(offer.upgradeAvailable).toBe(false);
    expect(PLANS.map(p => offer.buyable(p.priceKey))).toEqual([false, false, false]);
  });

  it('production + live catalogue: the bigger plans can be bought', () => {
    const offer = planOffer({plans: PLANS, current: 'free', entitled: true, catalogue: catalogue('live'), production: true});
    expect(offer.upgradeAvailable).toBe(true);
    expect(PLANS.map(p => offer.buyable(p.priceKey))).toEqual([false, true, true]);
  });

  it('production + live but not ready: nothing to buy', () => {
    expect(planOffer({plans: PLANS, current: 'free', entitled: true, catalogue: catalogue('live', false), production: true}).upgradeAvailable).toBe(false);
  });

  it('the Preview and development: test payments grant, so the test catalogue is on sale', () => {
    expect(planOffer({plans: PLANS, current: 'free', entitled: true, catalogue: catalogue('test'), production: false}).upgradeAvailable).toBe(true);
  });

  it('catalogue unreachable: our own table decides (the checkout says so if it fails)', () => {
    expect(planOffer({plans: PLANS, current: 'pro', entitled: true, catalogue: null, production: true}).upgradeAvailable).toBe(true);
    expect(planOffer({plans: PLANS, current: 'team', entitled: true, catalogue: null, production: true}).upgradeAvailable).toBe(false);
  });

  it('saleStateOf: the reason a plan checkout is refused', () => {
    expect(saleStateOf(true, {ready: true, mode: 'test'})).toBe('test_mode');
    expect(saleStateOf(true, {ready: false, mode: 'live'})).toBe('not_ready');
    expect(saleStateOf(true, {ready: true, mode: 'live'})).toBe('on');
    expect(saleStateOf(false, {ready: false, mode: 'test'})).toBe('on');
    expect(saleStateOf(true, null)).toBe('on');
  });
});

describe('REQ-1: plansOnSale (what entitlements and the grace clock use)', () => {
  beforeEach(() => {
    resetSaleStateForTests();
    env.calls = 0;
  });
  afterEach(() => {
    env.production = false;
    env.catalogue = {ok: true, data: {ready: true, mode: 'test', prices: []}};
  });

  it('production with a test-mode catalogue: not on sale (no grace clock, no read-only, no upgrade)', async () => {
    env.production = true;
    expect(await saleState()).toBe('test_mode');
    expect(await plansOnSale()).toBe(false);
  });

  it('outside production it never asks the platform', async () => {
    expect(await plansOnSale()).toBe(true);
    expect(env.calls).toBe(0);
  });

  it('the platform failing keeps the last answer (an outage never flips grace clocks)', async () => {
    env.production = true;
    expect(await plansOnSale()).toBe(false);
    expect(env.calls).toBe(1);
    // Within the trusted time: no second platform call.
    expect(await plansOnSale()).toBe(false);
    expect(env.calls).toBe(1);
    // Stale, and the platform is down: the stale answer at once, the reload fails, the answer stands.
    vi.useFakeTimers({toFake: ['Date']});
    try {
      vi.setSystemTime(Date.now() + 10 * 60_000);
      env.catalogue = new Error('down');
      expect(await plansOnSale()).toBe(false);
      await Promise.resolve();
      expect(await plansOnSale()).toBe(false);
      expect(env.calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
    resetSaleStateForTests();
    // Never known: on sale, the behaviour before this check.
    expect(await plansOnSale()).toBe(true);
  });

  it('live and ready: on sale', async () => {
    env.production = true;
    env.catalogue = {ok: true, data: {ready: true, mode: 'live', prices: []}};
    expect(await plansOnSale()).toBe(true);
  });
});

describe('REQ-6: the stranger screen tells the truth', () => {
  const en = JSON.parse(readFileSync(join(__dirname, '..', 'src', 'i18n', 'messages', 'en.json'), 'utf8')) as Record<string, string>;
  const screen = readFileSync(join(__dirname, '..', 'src', 'app', 'boards', 'access-request.tsx'), 'utf8');

  it('says to ask for an invite link, and that nothing was sent', () => {
    expect(en['access.needsInvite']).toMatch(/invite link/i);
    expect(en['access.needsInvite']).not.toMatch(/sent|email/i);
    expect(en['access.needsInviteStatus']).toMatch(/no request was sent/i);
  });

  it('shows that copy for `needs_invite`, never the "sent" line', () => {
    expect(screen).toMatch(/status === 'needs_invite' \? t\('access\.needsInvite'\)/);
    expect(screen).toMatch(/status === 'needs_invite' \? \(\s*<p className="lf-access-note" role="status">\s*\{t\('access\.needsInviteStatus'\)\}/);
  });
});
