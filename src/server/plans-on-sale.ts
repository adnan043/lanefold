import {config} from '../platform/config';
import {listPrices} from '../platform/payments';

/**
 * REQ-1: can a workspace plan be bought for real right now?
 *
 * On the live site a plan is granted only by a LIVE payment (`payments-hooks.ts` `modeGrants`). Until the owner connects
 * a live payment gateway the catalogue is in test mode: a checkout would take a test card, say "paid" and change
 * nothing. So while the live site's catalogue is in test mode (or cannot take payments at all) nothing is on sale:
 * no upgrade is offered, a plan checkout is refused (409 `payments_test_mode` / `payments_not_ready`), and, as with no
 * priced plan at all (REQ-8 "no way out, no lock-in"), no grace clock starts and no workspace turns read-only.
 * The Preview and development always take test payments that grant: there everything is on sale.
 *
 * Cheap on the hot path (entitlements read it on every write): one catalogue read per isolate every few minutes. A
 * stale answer is returned at once while a fresh one loads (stale-while-revalidate); only the very first read of an
 * isolate waits (bounded by the platform helper's own timeout). When the platform cannot answer, the last known answer stands (else "on
 * sale", the behaviour before this check): an outage never starts or drops grace clocks by itself.
 */
export type SaleState = 'on' | 'test_mode' | 'not_ready';

/** How long one catalogue answer is trusted (the owner connecting a live gateway shows within this time). */
const CATALOGUE_TTL_MS = 300_000;

/** Pure: the state for a catalogue answer (`null` = the platform did not answer). */
export function saleStateOf(production: boolean, catalogue: {ready: boolean; mode: string} | null): SaleState {
  if (!production || !catalogue) return 'on';
  if (catalogue.mode !== 'live') return 'test_mode';
  return catalogue.ready ? 'on' : 'not_ready';
}

let lastKnown: {state: SaleState; at: number} | null = null;
let loading: Promise<SaleState> | null = null;

async function load(origin: string | URL): Promise<SaleState> {
  try {
    const catalogue = await listPrices(origin, {ttlSeconds: CATALOGUE_TTL_MS / 1000});
    if (catalogue.ok) {
      const state = saleStateOf(true, catalogue.data);
      lastKnown = {state, at: Date.now()};
      return state;
    }
  } catch {
    // No Site Key or the platform did not answer: keep the last answer.
  }
  // Failed: keep the last answer and ask again in a minute (not on every request meanwhile).
  if (lastKnown) lastKnown = {state: lastKnown.state, at: Date.now() - CATALOGUE_TTL_MS + 60_000};
  return lastKnown?.state ?? 'on';
}

/** Never throws. `url`: the request's (any URL of this site); the jobs pass none and the site's own address is used. */
export async function saleState(url?: string | URL | null): Promise<SaleState> {
  if (!config.production) return 'on';
  if (lastKnown && Date.now() - lastKnown.at < CATALOGUE_TTL_MS) return lastKnown.state;
  const origin = url ?? config.siteUrl;
  if (!origin) return lastKnown?.state ?? 'on';
  // One load at a time per isolate.
  const pending = (loading ??= load(origin).finally(() => {
    loading = null;
  }));
  return lastKnown ? lastKnown.state : pending;
}

/** True when a plan can be bought for real now (see `saleState`). */
export async function plansOnSale(url?: string | URL | null): Promise<boolean> {
  return (await saleState(url)) === 'on';
}

/** Tests only: forget the last answer. */
export function resetSaleStateForTests(): void {
  lastKnown = null;
  loading = null;
}
