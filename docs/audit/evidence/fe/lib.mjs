// Shared Playwright helpers for the FE audit (functional server only).
import {createRequire} from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
export const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {chromium} = require(process.env.HOME + '/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core');
export const BASE = 'http://localhost:4399';
export const PW = 'Audit-Only-2026!x';
export const OUT = new URL('.', import.meta.url).pathname;
const AXE = fs.readFileSync(S + '/fe-axe/node_modules/axe-core/axe.min.js', 'utf8');
export async function launch() { return chromium.launch({executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox']}); }
export async function context(browser, opts = {}) {
  const ctx = await browser.newContext({viewport: {width: 1440, height: 900}, ...opts});
  return ctx;
}
/** Attach listeners: console errors, page errors, CSP violations, failed (>=400) requests. */
export function watch(page) {
  const log = {console: [], pageErrors: [], csp: [], failed: []};
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') log.console.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', e => log.pageErrors.push(String(e).slice(0, 300)));
  page.on('response', r => { if (r.status() >= 400) log.failed.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`); });
  page.on('requestfailed', r => { const f = r.failure()?.errorText; if (f !== 'net::ERR_ABORTED') log.failed.push(`FAIL ${f} ${r.url().replace(BASE, '')}`); });
  return log;
}
export async function cspHook(page) {
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)); });
}
export async function signIn(page, email, opts = {}) {
  await page.goto(BASE + '/account/login/' + (opts.next ? '?next=' + encodeURIComponent(opts.next) : ''));
  await page.locator('#use-password').click();
  await page.locator('#login-password-email').fill(email);
  await page.locator('#login-password').fill(PW);
  await Promise.all([page.waitForURL(u => !u.pathname.startsWith('/account/login'), {timeout: 30000}), page.locator('#login-form button[type=submit]').click()]);
}
export async function axe(page, tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']) {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({content: AXE}).catch(async () => page.evaluate(AXE));
  return page.evaluate(async tags => {
    const r = await window.axe.run(document, {runOnly: {type: 'tag', values: tags}, resultTypes: ['violations']});
    return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, nodes: v.nodes.slice(0, 4).map(n => `${n.target.join(' ')} :: ${(n.failureSummary || '').split('\n').slice(1, 2).join('').slice(0, 160)}`)}));
  }, tags);
}
export async function overflow(page) {
  return page.evaluate(() => {
    const w = document.documentElement.clientWidth;
    const sw = document.documentElement.scrollWidth;
    const wide = [];
    if (sw > w + 1) for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); if (r.right > w + 1 && r.width > 0 && getComputedStyle(el).position !== 'fixed') { wide.push(`${el.tagName.toLowerCase()}.${[...el.classList].join('.')} right=${Math.round(r.right)}`); if (wide.length > 5) break; } }
    return {w, sw, wide};
  });
}
/** Visible interactive elements smaller than min px in either dimension. */
export async function smallTargets(page, min = 44) {
  return page.evaluate(min => {
    const out = [];
    for (const el of document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=menuitem], [role=option], [tabindex="0"]')) {
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || r.bottom < 0 || r.top > innerHeight) continue;
      if (el.closest('p, li') && el.tagName === 'A' && !el.closest('nav')) continue; // inline links exempt
      if (r.width < min || r.height < min) out.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  }, min);
}
export async function headings(page) {
  return page.evaluate(() => ({h1: [...document.querySelectorAll('h1')].map(h => h.textContent.trim().slice(0, 60)), focused: document.activeElement ? `${document.activeElement.tagName} ${document.activeElement.textContent?.trim().slice(0, 40)}` : null}));
}
export async function shot(page, name, opts = {}) { await page.screenshot({path: `${OUT}${name}.png`, type: 'png', ...opts}); }
export const sleep = ms => new Promise(r => setTimeout(r, ms));
/** A fresh signed-in context (stored sessions rotate, so sign in every time). */
export async function signedContext(browser, who, opts = {}) {
  const ctx = await context(browser, opts); const p = await ctx.newPage(); await signIn(p, `${who}@audit.example.com`); await p.close(); return ctx;
}
