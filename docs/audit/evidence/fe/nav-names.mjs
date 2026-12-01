// The app sidebar rail at desktop: accessible names of nav links/buttons (axe link-name / button-name).
import {launch, context, BASE, S, shot} from './lib.mjs';
const b = await launch();
for (const w of [1440, 1024]) {
  const ctx = await context(b, {storageState: `${S}/fe-state-fe-alice.json`, viewport: {width: w, height: 900}}); const p = await ctx.newPage();
  await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(3500);
  const snap = await p.locator('nav, .app-sidebar').first().ariaSnapshot().catch(e => String(e));
  console.log(w, snap);
  console.log(await p.evaluate(() => [...document.querySelectorAll('.app-sidebar a, .app-sidebar button')].slice(0, 10).map(e => { const s = e.querySelector('span:not(.icon)') || e.lastElementChild; return `${e.tagName} aria-label=${e.getAttribute('aria-label')} title=${e.getAttribute('title')} text="${e.textContent.trim()}" spanDisplay=${s ? getComputedStyle(s).display + '/' + getComputedStyle(s).visibility + '/' + getComputedStyle(s).width : '-'}`; }).join('\n')));
  await ctx.close();
}
await b.close();
