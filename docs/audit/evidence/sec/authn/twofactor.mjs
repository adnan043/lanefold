// Two-step sign-in: password alone gives no session; emailed-code sign-in still asks; challenge can't be used as a session;
// TOTP replay refused; recovery code single use; challenge dies with logout-all.
import crypto from 'node:crypto';
import {Client, PASSWORD} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {lastMail, sleep} from './lib.mjs';
const b32 = s => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = ''; for (const ch of s.replace(/=+$/, '')) bits += A.indexOf(ch).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
const totp = (secret, t = Date.now()) => { const step = Math.floor(t / 30000); const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', b32(secret)).update(buf).digest(); const o = h[19] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); };
const who = 'sec2-c@audit.example.com';
const IP = {headers: {'cf-connecting-ip': '10.77.2.' + Math.floor(Math.random() * 250)}};
const me = await new Client().signIn(who);
let r = await me.req('POST', '/auth/two-factor/setup', {password: PASSWORD});
const secret = r.json.secret;
const enableCode = totp(secret); const enableAt = Date.now();
r = await me.req('POST', '/auth/two-factor/enable', {code: enableCode});
const codes = r.json.recoveryCodes; console.log('enabled', r.status, 'recovery codes', codes.length);
// password-only
const x = new Client(); await x.req('GET', '/auth/csrf');
r = await x.req('POST', '/auth/login', {email: who, password: PASSWORD}, IP);
console.log('login with password', r.status, 'twoFactor', r.json.twoFactor, 'session cookie set:', x.jar.has('site_at'));
const challenge = r.json.challenge;
r = await x.req('GET', '/auth/me'); console.log('/auth/me after password step only', r.status);
// challenge used as a cookie
const y = new Client(); y.jar.set('site_at', challenge); r = await y.req('GET', '/auth/me'); console.log('challenge as access cookie', r.status);
// emailed code path
const z = new Client(); await z.req('GET', '/auth/csrf');
r = await z.req('POST', '/auth/code', {email: who}, IP); await sleep(1500);
const code = lastMail(who, 'sign_in_code').code;
r = await z.req('POST', '/auth/code/verify', {email: who, code}, IP);
console.log('emailed code sign-in', r.status, 'twoFactor', r.json?.twoFactor, 'session:', z.jar.has('site_at'));
// wrong code
r = await x.req('POST', '/auth/login/two-factor', {challenge, code: '000000'}, IP); console.log('wrong totp', r.status, r.json?.error, r.headers.get('retry-after'));
await sleep(Number(r.headers.get('retry-after') || 0) * 1000 + 200);
// replay totp used at enable (same step)
r = await x.req('POST', '/auth/login/two-factor', {challenge, code: enableCode}, IP); console.log('exact TOTP code used at enable replayed, same step?', Math.floor(enableAt/30000)===Math.floor(Date.now()/30000), r.status, r.json?.error ?? 'ok');
// recovery code single use
const w1 = new Client(); await w1.req('GET', '/auth/csrf');
let ch = (await w1.req('POST', '/auth/login', {email: who, password: PASSWORD}, IP)).json.challenge;
r = await w1.req('POST', '/auth/login/two-factor', {challenge: ch, code: codes[0]}, IP); console.log('recovery code #1 first use', r.status);
const w2 = new Client(); await w2.req('GET', '/auth/csrf');
ch = (await w2.req('POST', '/auth/login', {email: who, password: PASSWORD}, IP)).json.challenge;
r = await w2.req('POST', '/auth/login/two-factor', {challenge: ch, code: codes[0]}, IP); console.log('recovery code #1 reuse', r.status, r.json?.error);
// challenge after logout-all
await w1.req('POST', '/auth/logout-all');
r = await w2.req('POST', '/auth/login/two-factor', {challenge: ch, code: codes[1]}, IP); console.log('old challenge after logout-all', r.status, r.json?.error);
// cleanup
const v = await new Client(); await v.req('GET', '/auth/csrf');
ch = (await v.req('POST', '/auth/login', {email: who, password: PASSWORD}, IP)).json.challenge;
await v.req('POST', '/auth/login/two-factor', {challenge: ch, code: codes[2]}, IP);
r = await v.req('POST', '/auth/two-factor/disable', {password: PASSWORD}); console.log('disable (cleanup)', r.status);
