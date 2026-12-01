// Email change: password required, same answer for a taken address, confirm single use, other sessions end, takeover attempts.
import {Client, PASSWORD} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {lastMail, sleep, sql} from './lib.mjs';
const who = 'sec2-e@audit.example.com', to = `sec2-e2-${Date.now()}@audit.example.com`;
const s1 = await new Client().signIn(who); const s2 = await new Client().signIn(who);
let r = await s1.req('POST', '/auth/email', {email: to, password: 'wrong-Password-1!'}); console.log('wrong password', r.status, r.json?.error);
r = await s1.req('POST', '/auth/email', {email: 'sec2-a@audit.example.com', password: PASSWORD}); console.log('to a taken address', r.status, (r.json?.message ?? '').replace(/\S+@\S+/, '<addr>'));
r = await s1.req('POST', '/auth/email', {email: to, password: PASSWORD}); console.log('to a new address', r.status, (r.json?.message ?? '').replace(/\S+@\S+/, '<addr>'));
await sleep(1500);
const token = lastMail(to, 'confirm_email_change').token;
console.log('confirm link mailed only to the new address:', Boolean(token));
const anon = new Client(); await anon.req('GET', '/auth/csrf');
r = await anon.req('POST', '/auth/email/confirm', {token}); console.log('confirm', r.status, r.json?.error ?? 'ok');
r = await anon.req('POST', '/auth/email/confirm', {token}); console.log('confirm again', r.status, r.json?.error);
r = await s2.req('GET', '/auth/me'); console.log('other session after change', r.status, r.json?.error);
r = await anon.req('POST', '/auth/login', {email: who, password: PASSWORD}); console.log('old address can sign in', r.status);
// put it back for other tests
sql(`UPDATE users SET email='${who}' WHERE email='${to}'`);
