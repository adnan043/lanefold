// Every cookie set and every third-party request, public pages then the signed-in app. node cookies-thirdparty.mjs
import {createRequire} from 'node:module'; const {chromium} = createRequire(import.meta.url)(process.env.HOME + '/.npm/_npx/6bcb61ec6d5aea22/node_modules/playwright-core');
const BASE = 'http://localhost:4399';
const browser = await chromium.launch({executablePath: '/usr/bin/google-chrome', headless: true});
const ctx = await browser.newContext();
const page = await ctx.newPage();
const third = new Map(); const storage = {};
page.on('request', r => { const u = new URL(r.url()); if (!['localhost', '127.0.0.1'].includes(u.hostname) && !u.protocol.startsWith('data') && !u.protocol.startsWith('blob')) third.set(u.origin + u.pathname, (third.get(u.origin + u.pathname) || 0) + 1); });
const setCookieHeaders = new Set();
page.on('response', async r => { try { const h = await r.headersArray(); for (const x of h) if (x.name.toLowerCase() === 'set-cookie') setCookieHeaders.add(new URL(r.url()).pathname + ' -> ' + x.value.replace(/=([^;]{6})[^;]*/, '=$1…')); } catch {} });
async function visit(p) { await page.goto(BASE + p, {waitUntil: 'load', timeout: 45000}).catch(e => console.log('goto', p, e.message)); await page.waitForTimeout(2500); storage[p] = await page.evaluate(() => ({local: Object.keys(localStorage), session: Object.keys(sessionStorage)})).catch(() => null); }
for (const p of ['/', '/features/', '/pricing/', '/blog/', '/about/', '/account/login/']) await visit(p);
console.log('Cookies after public pages (no sign-in):', JSON.stringify((await ctx.cookies()).map(c => c.name)));
// Sign in through the same API the login form calls (the form's password step is behind a toggle).
await ctx.request.get(BASE + '/site-api/auth/csrf');
const csrf = (await ctx.cookies()).find(c => c.name === 'site_csrf')?.value ?? '';
const login = await ctx.request.post(BASE + '/site-api/auth/login', {headers: {Origin: BASE, 'x-csrf-token': csrf}, data: {email: 'priv-cookie@audit.example.com', password: 'Audit-Only-2026!x'}});
console.log('login', login.status());
for (const h of login.headersArray()) if (h.name.toLowerCase() === 'set-cookie') setCookieHeaders.add('/site-api/auth/login -> ' + h.value.replace(/=([^;]{6})[^;]*/, '=$1…'));
await page.waitForTimeout(4000);
for (const p of ['/app/', '/app/my-day', '/app/settings/notifications']) await visit(p);
await page.waitForTimeout(3000);
console.log('\nCookies after sign-in:');
for (const c of await ctx.cookies()) console.log(` ${c.name} domain=${c.domain} path=${c.path} httpOnly=${c.httpOnly} secure=${c.secure} sameSite=${c.sameSite} expires=${c.expires > 0 ? new Date(c.expires * 1000).toISOString() : 'session'}`);
console.log('\nSet-Cookie headers seen (values truncated):'); for (const s of setCookieHeaders) console.log(' ' + s);
console.log('\nWeb storage keys per page:', JSON.stringify(storage));
console.log('\nThird-party requests:', third.size ? '' : 'NONE'); for (const [k, v] of third) console.log(` ${v}x ${k}`);
await browser.close();
