// Polling proof: counts /site-api requests a signed-in page makes over a window while VISIBLE (with simulated input,
// so the "active" intervals apply), then while HIDDEN (another tab in front). Production preview on :4396.
//   node polling.mjs board 60   |   node polling.mjs chat 60
import {readFileSync} from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ??= 'http://localhost:4396';
const B = process.env.AUDIT_BASE;
const {chromium} = await import(`${process.env.HOME}/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core/index.mjs`);
const {Client} = await import(`${S}/tools/client.mjs`);
const fx = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)));
const [which = 'board', secs = '60'] = process.argv.slice(2);
const WIN = Number(secs) * 1000;
const c = await new Client().signIn('perf-owner@audit.example.com');
const browser = await chromium.launch({executablePath: '/usr/bin/google-chrome', args: ['--headless=new']});
const ctx = await browser.newContext();
await ctx.addCookies([...c.jar].map(([name, value]) => ({name, value, url: B})));
// Headless Chrome keeps every tab 'visible', so the hidden state is simulated: document.hidden/visibilityState read a
// flag, and a real 'visibilitychange' event is dispatched (what the app and TanStack Query listen to).
await ctx.addInitScript(() => {
  window.__hidden = false;
  Object.defineProperty(Document.prototype, 'hidden', {configurable: true, get: () => window.__hidden});
  Object.defineProperty(Document.prototype, 'visibilityState', {configurable: true, get: () => (window.__hidden ? 'hidden' : 'visible')});
});
const setHidden = h => page.evaluate(h => { window.__hidden = h; document.dispatchEvent(new Event('visibilitychange')); if (!h) window.dispatchEvent(new Event('focus')); }, h);
const page = await ctx.newPage();
const log = [];
page.on('request', r => { const u = new URL(r.url()); if (u.pathname.startsWith('/site-api/')) log.push({t: Date.now(), p: u.pathname.replace(/\d+/g, ':n')}); });
const url = which === 'chat' ? `${B}/app/chat?c=${fx.conversationId}` : `${B}/app/b/${fx.boardId}/`;
await page.goto(url, {waitUntil: 'networkidle'});
await page.waitForTimeout(3000);
const count = (from, to) => { const m = {}; for (const x of log) if (x.t >= from && x.t < to) m[x.p] = (m[x.p] || 0) + 1; return m; };
// Visible + active: move the mouse every 5 s.
let t0 = Date.now();
const vis1 = await page.evaluate(() => document.visibilityState);
while (Date.now() - t0 < WIN) { await page.mouse.move(100 + Math.random() * 200, 200); await page.waitForTimeout(5000); }
const visible = count(t0, Date.now());
// Hidden: another tab in front.
await setHidden(true);
await page.waitForTimeout(1500);
const vis2 = await page.evaluate(() => document.visibilityState);
let t1 = Date.now();
await page.waitForTimeout(WIN);
const hidden = count(t1, Date.now());
// Back: visible again, idle (no input) for the same window.
await setHidden(false);
await page.waitForTimeout(1500);
let t2 = Date.now();
await page.waitForTimeout(WIN);
const idleVisible = count(t2, Date.now());
console.log(JSON.stringify({which, windowS: WIN / 1000, states: [vis1, vis2], visibleActive: visible, hidden, visibleIdleAfterReturn: idleVisible}, null, 1));
await browser.close();
