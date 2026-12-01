import {launch, context, watch, BASE, S, shot} from './lib.mjs';
const b = await launch(); const ctx = await context(b, {storageState: `${S}/fe-state-fe-alice.json`}); const p = await ctx.newPage(); const log = watch(p);
await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(4000);
console.log(await p.evaluate(() => [...document.querySelectorAll('button, a[href], [role=button], input, [tabindex="0"]')].filter(e => e.getBoundingClientRect().width).map(e => `${e.tagName}${e.className && typeof e.className === 'string' ? '.' + e.className.split(' ').slice(0, 2).join('.') : ''} name="${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`).join('\n')));
await shot(p, 'board-1440');
console.log(log);
await b.close();
