// SEC (inject slice): opens every page that shows the payloads from 01-fixture-xss-sqli.mjs in headless Chrome, signed in as
// sec3-alice, and reports whether any payload ran (window.xss called) and whether raw <img onerror> nodes exist in the DOM.
// Run: node 02-render-check.mjs  (after 01; reads ./fixture.json)
import fs from 'node:fs';
const pw = await import(`${process.env.HOME}/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core/index.js`); const chromium = pw.chromium ?? pw.default.chromium;
const BASE = process.env.AUDIT_BASE || 'http://localhost:4398';
const fx = JSON.parse(fs.readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({executablePath: '/usr/bin/google-chrome', headless: true});
const ctx = await browser.newContext();
await ctx.addInitScript(() => { window.__xss = []; window.xss = n => window.__xss.push(String(n)); window.alert = n => window.__xss.push('alert:' + n); });
const page = await ctx.newPage();
const csp = [];
page.on('console', m => { if (/Content Security Policy|Refused/i.test(m.text())) csp.push(m.text().slice(0, 160)); });
page.on('dialog', d => { csp.push('DIALOG ' + d.message()); d.dismiss(); });
// sign in with the audit Client, then copy its cookies into the browser context
const {Client} = await import('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs');
const cl = await new Client().signIn(process.env.AS || 'sec3-alice@audit.example.com');
await ctx.addCookies([...cl.jar].map(([name, value]) => ({name, value, url: BASE})));
console.log('cookies', [...cl.jar.keys()].join(','));
const pages = [
  ['board', `/app/b/${fx.board}`],
  ['card panel', `/app/b/${fx.board}/c/${fx.card}`],
  ['chat', `/app/chat?c=${fx.conv}`],
  ['my-day', `/app/my-day`],
  ['home', `/app/`],
  ['public board (anon ctx later)', fx.share],
];
for (const [name, path] of pages) {
  await page.goto(path.startsWith('http') ? path : BASE + path, {waitUntil: 'networkidle'}).catch(e => console.log('goto', e.message));
  await page.waitForTimeout(2500);
  if (name === 'card panel') { // hover / click every link to catch handler-based payloads
    for (const a of await page.$$('a[href]')) { const h = await a.getAttribute('href'); if (/^(javascript|data|vbscript):/i.test(h || '')) console.log('  DANGEROUS HREF', h); }
  }
  const res = await page.evaluate(() => ({
    ran: window.__xss,
    imgOnerror: document.querySelectorAll('img[onerror], svg[onload]').length, injectedScripts: [...document.querySelectorAll('script:not([src])')].filter(s => /xss/.test(s.textContent)).length,
    textHits: (document.body.innerText.match(/onerror=/g) || []).length,
  }));
  console.log(name.padEnd(30), JSON.stringify(res));
}
console.log('CSP/dialog messages:', csp.length ? csp : 'none');
await browser.close();
