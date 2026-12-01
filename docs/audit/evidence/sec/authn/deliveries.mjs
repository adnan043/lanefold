// Job + payment deliveries. Live: unsigned / bad-signature POSTs to the delivery paths and provider-webhook paths.
// Offline: the managed `signatureOk` with a known secret (bad mac, stale timestamp, extra v1s, empty).
// BG_BUNDLE = an esbuild bundle of src/platform/background.ts (esbuild src/platform/background.ts --bundle --packages=external --format=esm --platform=node "--external:cloudflare:*" "--external:astro:*")
// Run: node --import <repo>/tests/load/lib/ts-hook.mjs docs/audit/evidence/sec/authn/deliveries.mjs
import crypto from 'node:crypto';
const BASE = process.env.AUDIT_BASE || 'http://localhost:4398';
const post = async (p, body, headers = {}) => { const r = await fetch(BASE + p, {method: 'POST', body, headers: {'content-type': 'application/json', ...headers}}); return `${r.status} ${(await r.text()).slice(0, 100)}`; };
const ev = JSON.stringify({id: 'evt_sec2', type: 'checkout.paid', mode: 'live', data: {}});
for (const p of ['/site-api/_platform/jobs', '/site-api/_platform/payments', '/site-api/_platform/jobs/', '/site-api/_platform/Payments', '/site-api/payment-webhooks/stripe', '/site-api/payment-webhooks/paypal', '/site-api/payment-webhooks/ezypay']) {
  console.log('LIVE unsigned', p.padEnd(40), await post(p, ev));
  console.log('LIVE bad sig  ', p.padEnd(40), await post(p, ev, {'x-site-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}`}));
}
const {signatureOk} = await import(process.env.BG_BUNDLE);
const secret = 'audit-only-test-secret';
const sign = (t, body, s = secret) => crypto.createHmac('sha256', s).update(`${t}.${body}`).digest('hex');
const now = Math.floor(Date.now() / 1000);
const cases = [
  ['valid', `t=${now},v1=${sign(now, ev)}`, true],
  ['wrong secret', `t=${now},v1=${sign(now, ev, 'other')}`, false],
  ['body changed', `t=${now},v1=${sign(now, ev + ' ')}`, false],
  ['stale t (-10 min)', `t=${now - 600},v1=${sign(now - 600, ev)}`, false],
  ['future t (+10 min)', `t=${now + 600},v1=${sign(now + 600, ev)}`, false],
  ['no v1', `t=${now}`, false],
  ['empty v1', `t=${now},v1=`, false],
  ['uppercase hex', `t=${now},v1=${sign(now, ev).toUpperCase()}`, false],
  ['valid among junk v1s', `t=${now},v1=00,v1=${sign(now, ev)}`, true],
  ['t as float', `t=${now}.0,v1=${sign(`${now}.0`, ev)}`, null],
];
for (const [label, header, expect] of cases) console.log('OFFLINE', label.padEnd(24), await signatureOk(secret, ev, header), 'expected', expect);
