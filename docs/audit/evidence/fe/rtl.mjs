// RTL (ar, fe-cara) board + card panel + chat; My Day as fe-bob in two zones.
import {launch, context, watch, BASE, signedContext, overflow, shot, axe} from './lib.mjs';
const b = await launch(); const out = {};
const ctx = await signedContext(b, 'fe-cara'); const p = await ctx.newPage(); const log = watch(p);
for (const [path, name] of [['/app/b/6', 'rtl-board-ar'], ['/app/b/6/c/24', 'rtl-card-ar'], ['/app/chat', 'rtl-chat-ar']]) {
  await p.goto(BASE + path); await p.waitForTimeout(4000);
  out[path] = await p.evaluate(() => ({dir: document.documentElement.dir, lang: document.documentElement.lang, lane1: Math.round(document.querySelector('.lf-lane')?.getBoundingClientRect().right || 0), sidebarLeft: Math.round(document.querySelector('.app-sidebar')?.getBoundingClientRect().left ?? -1), dialogLeft: Math.round(document.querySelector('dialog[open]')?.getBoundingClientRect().left ?? -1)}));
  out[path].overflow = await overflow(p); out[path].axe = (await axe(p)).map(a => [a.id, a.n]);
  await shot(p, name);
}
out.log = log; await ctx.close();
const st = await (await signedContext(b, 'fe-bob')).storageState();
for (const tz of ['UTC', 'America/Los_Angeles']) {
  const c = await context(b, {storageState: st, timezoneId: tz}); const q = await c.newPage();
  await q.goto(BASE + '/app/my-day'); await q.waitForTimeout(4000);
  out['myday-bob ' + tz] = (await q.locator('main').innerText()).replace(/\n+/g, ' / ').slice(0, 500);
  await c.close();
}
console.log(JSON.stringify(out, null, 1)); await b.close();
