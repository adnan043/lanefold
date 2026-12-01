// Sweep 2: public pages (anonymous) and /dashboard (site admin fe-alice) at 1440 light/dark and 375 touch.
import fs from 'node:fs';
import {launch, context, watch, BASE, axe, overflow, smallTargets, headings, cspHook, signedContext, shot} from './lib.mjs';
const [who, outFile, ...paths] = process.argv.slice(2);
const b = await launch(); const res = {};
const base = who === 'anon' ? null : await signedContext(b, who);
const state = base ? await base.storageState() : undefined; if (base) await base.close();
for (const path of paths) {
  res[path] = {};
  for (const [w, h, scheme, mobile] of [[1440, 900, 'light'], [1440, 900, 'dark'], [375, 812, 'light', true]]) {
    const ctx = await context(b, {storageState: state, viewport: {width: w, height: h}, colorScheme: scheme, isMobile: !!mobile, hasTouch: !!mobile});
    const p = await ctx.newPage(); await cspHook(p); const log = watch(p);
    const resp = await p.goto(BASE + path).catch(e => null); await p.waitForTimeout(3000);
    const r = {status: resp?.status(), url: p.url().replace(BASE, ''), overflow: await overflow(p), h: await headings(p)};
    r.axe = (await axe(p)).map(a => ({id: a.id, n: a.n, nodes: a.nodes.slice(0, 2)}));
    if (mobile) r.small = (await smallTargets(p)).slice(0, 12);
    r.csp = await p.evaluate(() => window.__csp); r.log = log;
    if (process.env.SHOTS && w === 375) await shot(p, 'sw2-' + path.replace(/[^a-z0-9]+/gi, '_') + '-375');
    res[path][`${w}-${scheme}`] = r; await ctx.close();
  }
  fs.writeFileSync(outFile, JSON.stringify(res, null, 1));
}
await b.close();
