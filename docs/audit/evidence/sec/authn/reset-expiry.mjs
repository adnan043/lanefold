// An expired reset row (inserted with a known token) must be refused; a fresh one with the same shape accepted.
import crypto from 'node:crypto';
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {sql} from './lib.mjs';
const tok = () => crypto.randomBytes(32).toString('base64url');
const h = t => crypto.createHash('sha256').update(t).digest('hex');
const uid = sql(`SELECT id FROM users WHERE email='sec2-d@audit.example.com'`);
const [te, tf] = [tok(), tok()];
sql(`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (${uid}, '${h(te)}', now() - interval '1 second'), (${uid}, '${h(tf)}', now() + interval '20 minutes')`);
const c = new Client(); await c.req('GET', '/auth/csrf');
let r = await c.req('POST', '/auth/reset-password', {token: te, password: 'Audit-Only-2026!x'});
console.log('expired token', r.status, r.json?.error);
r = await c.req('POST', '/auth/reset-password', {token: tf, password: 'Audit-Only-2026!x'});
console.log('valid token (control)', r.status, r.json?.error ?? 'ok');
