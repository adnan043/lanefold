// (1) Emailed sign-in code: wrong guesses from many IPs must lock the ADDRESS, and the real code must then not work.
// (2) DELETE /auth/sessions/:id with another user's session id must not revoke it.
import {Client, PASSWORD} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {lastMail, sleep, sql} from './lib.mjs';
const who = 'sec2-d@audit.example.com';
const c = new Client(); await c.req('GET', '/auth/csrf');
let r = await c.req('POST', '/auth/code', {email: who}, {headers: {'cf-connecting-ip': '10.90.0.1'}}); await sleep(1500);
const code = lastMail(who, 'sign_in_code').code;
const statuses = [];
for (let i = 0; i < 15; i++) {
  let g = String((Number(code) + 1 + i) % 1e6).padStart(6, '0');
  r = await c.req('POST', '/auth/code/verify', {email: who, code: g}, {headers: {'cf-connecting-ip': `10.90.${i + 1}.7`}});
  statuses.push(r.status);
}
console.log('15 wrong guesses from 15 IPs:', statuses.join(','));
r = await c.req('POST', '/auth/code/verify', {email: who, code}, {headers: {'cf-connecting-ip': '10.90.200.7'}});
console.log('the real code afterwards', r.status, r.json?.error ?? 'signed in');
// sessions IDOR
const victim = await new Client().signIn('sec2-e@audit.example.com');
const vid = sql(`SELECT id FROM users WHERE email='sec2-e@audit.example.com'`);
const vsess = sql(`SELECT id FROM refresh_tokens WHERE user_id=${vid} AND revoked_at IS NULL ORDER BY id DESC LIMIT 1`);
const attacker = await new Client().signIn('sec2-a@audit.example.com');
r = await attacker.req('GET', '/auth/sessions'); console.log('own sessions list', r.status, 'keys', Object.keys(r.json?.sessions?.[0] ?? {}).join(','));
r = await attacker.req('DELETE', `/auth/sessions/${vsess}`); console.log("DELETE another user's session", r.status, r.json?.error);
r = await victim.req('GET', '/auth/me'); console.log('victim still signed in', r.status);
