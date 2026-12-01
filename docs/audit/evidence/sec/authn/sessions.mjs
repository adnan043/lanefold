// Sessions: cookie flags, refresh rotation + reuse detection, logout / logout-all, password change.
// AUDIT_BASE=http://localhost:4398 node docs/audit/evidence/sec/authn/sessions.mjs
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const log = (k, v) => console.log(k.padEnd(48), typeof v === 'string' ? v : JSON.stringify(v));
const clone = c => { const n = new Client(); n.jar = new Map(c.jar); return n; };

const a = await new Client().signIn('sec2-a@audit.example.com');
// 1. cookie flags as set by /auth/login (local host => no __Host- / Secure by design)
{
  const c = new Client(); await c.req('GET', '/auth/csrf');
  const r = await c.req('POST', '/auth/login', {email: 'sec2-a@audit.example.com', password: 'Audit-Only-2026!x'});
  for (const l of r.headers.getSetCookie()) log('set-cookie', l.replace(/=[^;]+/, '=<v>'));
}
// 2. refresh rotation + reuse detection
const before = clone(a);
let r = await a.req('POST', '/auth/refresh');
log('refresh #1', r.status);
const stolen = clone(before); // old refresh token (now rotated)
r = await stolen.req('POST', '/auth/refresh');
log('reuse of rotated refresh token', `${r.status} ${r.json?.error}`);
r = await a.req('GET', '/auth/me');
log('legit session after reuse detected (family revoked?)', r.status);
r = await a.req('POST', '/auth/refresh');
log('legit refresh after reuse', `${r.status} ${r.json?.error}`);

// 3. logout kills access JWT immediately (not just the cookie)
const b = await new Client().signIn('sec2-b@audit.example.com');
const bCopy = clone(b);
await b.req('POST', '/auth/logout');
r = await bCopy.req('GET', '/auth/me');
log('old access cookie after logout', `${r.status} ${r.json?.error}`);
r = await bCopy.req('POST', '/auth/refresh');
log('old refresh cookie after logout', `${r.status} ${r.json?.error}`);

// 4. logout-all from device 1 kills device 2
const c1 = await new Client().signIn('sec2-c@audit.example.com');
const c2 = await new Client().signIn('sec2-c@audit.example.com');
r = await c1.req('POST', '/auth/logout-all');
log('logout-all', r.status);
r = await c2.req('GET', '/auth/me'); log('device2 access after logout-all', `${r.status} ${r.json?.error}`);
r = await c2.req('POST', '/auth/refresh'); log('device2 refresh after logout-all', `${r.status} ${r.json?.error}`);

// 5. forged / tampered access token
const d = await new Client().signIn('sec2-d@audit.example.com');
const at = d.jar.get('site_at');
const [h, p, s] = at.split('.');
const claims = JSON.parse(Buffer.from(p, 'base64url'));
log('access claims keys', Object.keys(claims));
const forged = new Client(); forged.jar = new Map(d.jar);
forged.jar.set('site_at', [h, Buffer.from(JSON.stringify({...claims, sub: '2'})).toString('base64url'), s].join('.'));
r = await forged.req('GET', '/auth/me'); log('tampered sub', `${r.status} ${r.json?.error} viewer=${r.json?.user?.id}`);
const none = new Client(); none.jar = new Map(d.jar);
none.jar.set('site_at', [Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'), p, ''].join('.'));
r = await none.req('GET', '/auth/me'); log('alg none', `${r.status} ${r.json?.error}`);
