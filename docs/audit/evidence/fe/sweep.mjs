// Screen sweep: for each screen x viewport x theme: axe (light only, desktop), overflow, h1/focus, small targets (mobile), console/CSP/failed.
// node sweep.mjs <who> <outfile> [paths...]
import fs from 'node:fs';
import {launch, context, watch, BASE, axe, overflow, smallTargets, headings, shot, cspHook, signIn, S} from './lib.mjs';
const [who = 'fe-alice', outFile = 'sweep.out.json', ...paths] = process.argv.slice(2);
const b = await launch();
const stateFile = `${S}/fe-state-${who}.json`;
if (!fs.existsSync(stateFile) || process.env.RELOGIN) { const c = await context(b); const p = await c.newPage(); await signIn(p, `${who}@audit.example.com`); await c.storageState({path: stateFile}); await c.close(); }
const res = {};
const VIEWS = [{w: 1440, h: 900}, {w: 1024, h: 768}, {w: 768, h: 1024, mobile: true}, {w: 375, h: 812, mobile: true}];
for (const path of paths) {
  res[path] = {};
  for (const v of VIEWS) for (const scheme of (v.w === 1440 || v.w === 375 ? ['light', 'dark'] : ['light'])) {
    const ctx = await context(b, {storageState: stateFile, viewport: {width: v.w, height: v.h}, colorScheme: scheme, isMobile: !!v.mobile, hasTouch: !!v.mobile});
    const p = await ctx.newPage(); await cspHook(p); const log = watch(p);
    await p.goto(BASE + path); await p.waitForTimeout(3500);
    const key = `${v.w}-${scheme}`; const r = {};
    r.url = p.url().replace(BASE, '');
    r.overflow = await overflow(p);
    r.h = await headings(p);
    r.title = await p.title();
    if (v.w === 1440) r.axe = await axe(p);
    if (v.w === 375 && scheme === 'light') { r.small = await smallTargets(p); r.axe = await axe(p); }
    if (scheme === 'dark') r.axeContrast = (await axe(p, ['wcag2aa'])).filter(x => x.id === 'color-contrast');
    r.csp = await p.evaluate(() => window.__csp); r.log = log;
    const tag = path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'root';
    if (process.env.SHOTS) await shot(p, `sweep-${tag}-${key}`);
    res[path][key] = r; await ctx.close();
  }
}
fs.writeFileSync(outFile, JSON.stringify(res, null, 1));
await b.close();
