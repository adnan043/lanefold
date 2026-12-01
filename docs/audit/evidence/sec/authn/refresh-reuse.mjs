// Reuse of a rotated refresh token AFTER the 10 s grace window must revoke the whole family.
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const clone = c => { const n = new Client(); n.jar = new Map(c.jar); return n; };
const a = await new Client().signIn('sec2-e@audit.example.com');
const old = clone(a);
console.log('rotate', (await a.req('POST', '/auth/refresh')).status);
await new Promise(r => setTimeout(r, 11500));
const r = await old.req('POST', '/auth/refresh');
console.log('stolen old token after 11.5 s', r.status, r.json?.error);
console.log('legit /auth/me after reuse', (await a.req('GET', '/auth/me')).status);
console.log('legit refresh after reuse', (await a.req('POST', '/auth/refresh')).status);
