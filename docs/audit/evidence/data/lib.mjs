// Shared helpers for the Data & concurrency evidence scripts (attack server + audit_attack only).
// Run any script with:  AUDIT_BASE=http://localhost:4398 node --import $S/repo/tests/load/lib/ts-hook.mjs <script>
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const pg = (await import(`${S}/repo/node_modules/pg/lib/index.js`)).default;
const {hashPassword} = await import(`${S}/repo/src/platform/auth/password.ts`);
const {Client} = await import(`${S}/tools/client.mjs`);
export const DB = process.env.AUDIT_DB || 'audit_attack';
if (DB === 'lanefold') throw new Error('never the user database');
process.env.AUDIT_BASE ||= 'http://localhost:4398';
const base = fs.readFileSync(`${S}/.dbbase`, 'utf8').trim();

let pool;
export async function q(sql, params = []) {
  pool ||= new pg.Pool({connectionString: `${base}/${DB}`, max: 4});
  return (await pool.query(sql, params)).rows;
}
export async function end() { await pool?.end(); }

let hash;
/** Creates (or reuses) verified users `<prefix>-<i>@audit.example.com`, returns [{id,email}]. */
export async function mkUsers(prefix, n) {
  if (!prefix.startsWith('dba-')) throw new Error('prefix must start with dba-');
  hash ||= await hashPassword('Audit-Only-2026!x');
  const out = [];
  for (let i = 0; i < n; i++) {
    const email = `${prefix}-${i}@audit.example.com`;
    const [r] = await q(`INSERT INTO users (email, password_hash, name, email_verified_at, updated_at) VALUES ($1,$2,$3,now(),now())
      ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash RETURNING id`, [email, hash, `${prefix} ${i}`]);
    out.push({id: r.id, email});
  }
  return out;
}

let ipSeq = Math.floor(Math.random() * 200);
/** A signed-in client with its own cf-connecting-ip (so sign-in rate limits do not collide). */
export async function client(email) {
  const ip = `10.77.${ipSeq % 250}.${(ipSeq++ >> 8) % 250 + 1}`;
  const c = new Client();
  const orig = c.req.bind(c);
  c.req = (m, p, b, extra = {}) => orig(m, p, b, {...extra, headers: {'cf-connecting-ip': ip, ...(extra.headers || {})}});
  return c.signIn(email);
}
export async function clients(users) {
  const out = [];
  for (const u of users) out.push(await client(u.email)); // sequential: sign-in is scrypt-heavy
  return out;
}

/** Fires fn(i) n times at once (released together), returns the results with status counts. */
export async function race(n, fn) {
  let go; const gate = new Promise(r => (go = r));
  const ps = Array.from({length: n}, (_, i) => gate.then(() => fn(i)).catch(e => ({status: 'ERR', text: String(e)})));
  go();
  const res = await Promise.all(ps);
  const tally = {};
  for (const r of res) tally[r.status] = (tally[r.status] || 0) + 1;
  return {res, tally};
}
export const log = (...a) => console.log(...a);
