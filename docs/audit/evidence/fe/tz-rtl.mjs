// My Day grouping and card due-date display across browser time zones; Arabic RTL layout of board and card panel.
import {launch, context, watch, BASE, signedContext, overflow, shot, axe} from './lib.mjs';
const b = await launch(); const out = {utcNow: new Date().toISOString()};
const base = await signedContext(b, 'fe-alice'); const state = await base.storageState(); await base.close();
for (const tz of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Dhaka']) {
  const ctx = await context(b, {storageState: state, timezoneId: tz, locale: 'en-GB'}); const p = await ctx.newPage();
  await p.goto(BASE + '/app/my-day'); await p.waitForTimeout(3500);
  out['myday ' + tz] = (await p.locator('main').innerText()).replace(/\n+/g, ' / ').slice(0, 700);
  await p.goto(BASE + '/app/b/6/c/25'); await p.waitForTimeout(3500);
  out['card25 dates ' + tz] = await p.evaluate(() => [...document.querySelectorAll('dialog [class*=due], dialog [class*=date], dialog time')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 6));
  await ctx.close();
}
const ctx = await context(b, {storageState: state, locale: 'ar'}); 
await ctx.addCookies([{name: 'lf_locale', value: 'ar', url: BASE}]);
const p = await ctx.newPage(); const log = watch(p);
await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(4000);
out.rtl = await p.evaluate(() => ({dir: document.documentElement.dir, lang: document.documentElement.lang, h1: document.querySelector('h1')?.textContent, firstLaneX: document.querySelector('.lf-lane')?.getBoundingClientRect().right, vw: innerWidth, sidebarX: document.querySelector('.app-sidebar')?.getBoundingClientRect().left}));
out.rtlOverflow = await overflow(p);
await shot(p, 'rtl-board-ar');
await p.goto(BASE + '/app/b/6/c/24'); await p.waitForTimeout(3500);
await shot(p, 'rtl-card-ar');
out.rtlAxe = (await axe(p)).map(a => [a.id, a.n, a.nodes[0]]);
out.rtlLog = log;
console.log(JSON.stringify(out, null, 1)); await b.close();
