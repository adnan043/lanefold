// Card #2 (id 25): dueDate 2026-11-30, dueAt 2026-11-30T23:30Z. Show what the panel and the board card print per time zone.
import {launch, context, BASE, signedContext, shot} from './lib.mjs';
const b = await launch(); const base = await signedContext(b, 'fe-alice'); const state = await base.storageState(); await base.close();
for (const tz of ['Pacific/Pago_Pago', 'Pacific/Kiritimati']) {
  const ctx = await context(b, {storageState: state, timezoneId: tz}); const p = await ctx.newPage();
  await p.goto(BASE + '/app/b/6/c/25'); await p.waitForTimeout(4000);
  const r = await p.evaluate(() => ({chip: [...document.querySelectorAll('dialog .cd-date-chip, dialog [class*=date]')].map(e => `${e.className}: ${e.textContent.trim()}`).slice(0, 5), boardCard: document.querySelector('li[data-card-id="25"] .lf-meta')?.textContent, localNow: new Date().toString()}));
  console.log(tz, JSON.stringify(r));
  await shot(p, 'tz-card-' + tz.split('/')[1], {clip: {x: 440, y: 60, width: 1000, height: 380}});
  await ctx.close();
}
await b.close();
