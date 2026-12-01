// Auth pages: forms, validation, focus, a11y, layouts. node auth-pages.mjs
import {launch, context, watch, BASE, axe, overflow, smallTargets, shot, cspHook} from './lib.mjs';
const b = await launch();
const res = {};
for (const path of ['/account/login/', '/account/register/', '/account/forgot/', '/account/reset/?token=bogus', '/account/verify/']) {
  const ctx = await context(b); const p = await ctx.newPage(); await cspHook(p); const log = watch(p);
  await p.goto(BASE + path); await p.waitForTimeout(2000);
  const r = {axe: await axe(p), h1: await p.$$eval('h1', h => h.map(x => x.textContent.trim()))};
  for (const w of [375, 768, 1024]) { await p.setViewportSize({width: w, height: 800}); await p.waitForTimeout(200); r['ov' + w] = await overflow(p); if (w === 375) r.small375 = await smallTargets(p); }
  r.csp = await p.evaluate(() => window.__csp); r.log = log;
  res[path] = r; await ctx.close();
}
// Validation flows on login (password) and register
const ctx = await context(b); const p = await ctx.newPage(); const log = watch(p);
await p.goto(BASE + '/account/login/'); await p.waitForTimeout(1500);
// email code form: empty submit
await p.locator('#email-form button[type=submit]').click(); await p.waitForTimeout(400);
res.emailEmpty = await p.evaluate(() => { const i = document.querySelector('#login-email'); return {invalid: i.getAttribute('aria-invalid'), desc: i.getAttribute('aria-describedby'), descText: (i.getAttribute('aria-describedby') || '').split(' ').map(id => document.getElementById(id)?.textContent.trim()).join('|'), focused: document.activeElement?.id}; });
await p.locator('#use-password').click();
await p.locator('#login-form button[type=submit]').click(); await p.waitForTimeout(400);
res.pwEmpty = await p.evaluate(() => ['#login-password-email', '#login-password'].map(s => { const i = document.querySelector(s); return {s, invalid: i.getAttribute('aria-invalid'), descText: (i.getAttribute('aria-describedby') || '').split(' ').map(id => document.getElementById(id)?.textContent.trim()).join('|')}; }).concat([{focused: document.activeElement?.id}]));
// wrong password -> server error, pending state, double submit
await p.locator('#login-password-email').fill('fe-bob@audit.example.com'); await p.locator('#login-password').fill('wrong-password-123');
let posts = 0; p.on('request', r => { if (r.method() === 'POST' && r.url().includes('/auth/login')) posts++; });
await p.route('**/site-api/auth/login', async route => { await new Promise(r => setTimeout(r, 1500)); await route.continue(); });
const btn = p.locator('#login-form button[type=submit]');
await btn.click(); await p.waitForTimeout(150);
res.pending = await btn.evaluate(b => ({disabled: b.disabled, busy: b.getAttribute('aria-busy'), text: b.textContent.trim()}));
await btn.click({force: true}).catch(() => {}); await p.keyboard.press('Enter');
await p.waitForTimeout(2500);
res.wrongPw = await p.evaluate(() => ({status: [...document.querySelectorAll('#login-form [role=alert], #login-form .form-status, #login-form [aria-live]')].map(e => e.textContent.trim()).filter(Boolean), pwValue: document.querySelector('#login-password').value.length, focused: document.activeElement?.id}));
res.posts = posts;
await shot(p, 'auth-login-wrong-password', {clip: {x: 0, y: 0, width: 1440, height: 900}});
// reveal button
res.reveal = await p.evaluate(() => { const b = document.querySelector('#login-form .pw-reveal'); return {hidden: b.hidden, label: b.getAttribute('aria-label')}; });
// register validation
await p.goto(BASE + '/account/register/'); await p.waitForTimeout(1500);
await p.locator('#register-form button[type=submit]').click(); await p.waitForTimeout(400);
res.regEmpty = await p.evaluate(() => ['#register-name', '#register-email', '#register-password'].map(s => { const i = document.querySelector(s); return {s, invalid: i.getAttribute('aria-invalid'), descText: (i.getAttribute('aria-describedby') || '').split(' ').map(id => document.getElementById(id)?.textContent.trim()).join('|')}; }).concat([{focused: document.activeElement?.id}]));
await p.locator('#register-name').fill('X'); await p.locator('#register-email').fill('fe-bob@audit.example.com'); await p.locator('#register-password').fill('short');
await p.locator('#register-form button[type=submit]').click(); await p.waitForTimeout(500);
res.regShort = await p.evaluate(() => ({pw: document.querySelector('#register-password').getAttribute('aria-invalid'), focused: document.activeElement?.id, checks: document.querySelector('#register-password-checks')?.textContent.trim()}));
// forgot form
await p.goto(BASE + '/account/forgot/'); await p.waitForTimeout(1500);
res.forgotForms = await p.evaluate(() => [...document.forms].map(f => ({id: f.id, nv: f.noValidate, labels: [...f.querySelectorAll('input')].map(i => i.labels?.[0]?.textContent.trim())})));
await p.locator('form button[type=submit]').first().click(); await p.waitForTimeout(400);
res.forgotEmpty = await p.evaluate(() => { const i = document.querySelector('form input[type=email]'); return {invalid: i?.getAttribute('aria-invalid'), focused: document.activeElement?.id}; });
// reset with bogus token
await p.goto(BASE + '/account/reset/?token=bogus'); await p.waitForTimeout(1500);
res.resetText = (await p.locator('main').innerText()).slice(0, 400);
res.flowLog = log;
console.log(JSON.stringify(res, null, 1));
await b.close();
