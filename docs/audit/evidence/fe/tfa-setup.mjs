import {totp} from './totp.mjs';
import fs from 'node:fs';
const {Client} = await import('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs');
const c = await new Client().signIn('fe-tfa@audit.example.com');
const s = await c.ok('POST', '/auth/two-factor/setup', {password: 'Audit-Only-2026!x'});
const r = await c.req('POST', '/auth/two-factor/enable', {code: totp(s.secret)});
console.log(r.status, r.json && Object.keys(r.json));
fs.writeFileSync('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/fe-tfa-secret', s.secret);
