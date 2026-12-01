// Password reset: token single use, expiry honoured, old sessions end, other open reset links end.
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {lastMail, sleep, sql} from './lib.mjs';
const IP = {headers: {'cf-connecting-ip': '10.77.1.' + Math.floor(Math.random() * 250)}};
const who = 'sec2-b@audit.example.com';
const session = await new Client().signIn(who);
const anon = new Client(); await anon.req('GET', '/auth/csrf');
const ask = async () => { const r = await anon.req('POST', '/auth/forgot-password', {email: who}, IP); await sleep(1500); return [r.status, lastMail(who, 'password_reset').token]; };
const [s1, t1] = await ask(); const [s2, t2] = await ask();
console.log('two reset links issued', s1, s2, t1 !== t2);
let r = await anon.req('POST', '/auth/reset-password', {token: t2, password: 'Audit-Only-2026!x'}, IP);
console.log('use link #2', r.status, r.json?.error);
r = await anon.req('POST', '/auth/reset-password', {token: t2, password: 'Audit-Only-2026!x'}, IP);
console.log('reuse link #2', r.status, r.json?.error);
r = await anon.req('POST', '/auth/reset-password', {token: t1, password: 'Audit-Only-2026!x'}, IP);
console.log('older link #1 after a reset', r.status, r.json?.error);
r = await session.req('GET', '/auth/me'); console.log('pre-reset session', r.status, r.json?.error);
// expiry: issue, then age it in the DB
await sleep(61000); // mailDue spacing
const [, t3] = await ask();
sql(`UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email='${who}') AND used_at IS NULL`);
r = await anon.req('POST', '/auth/reset-password', {token: t3, password: 'Audit-Only-2026!x'}, IP);
console.log('expired link', r.status, r.json?.error);
