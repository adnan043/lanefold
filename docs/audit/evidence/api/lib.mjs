// Shared helpers for the API fuzz harness (audit only; runs against the ATTACK server).
//   AUDIT_BASE=http://localhost:4398 AUDIT_DB=audit_attack node docs/audit/evidence/api/<script>.mjs
import fs from 'node:fs';
import path from 'node:path';

export const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ||= 'http://localhost:4398';
process.env.AUDIT_DB ||= 'audit_attack';
const {Client: BaseClient, BASE_URL, PASSWORD} = await import(`${S}/tools/client.mjs`);
export {BASE_URL, PASSWORD};
const pg = (await import(`${S}/repo/node_modules/pg/lib/index.js`)).default;
export const HERE = path.dirname(new URL(import.meta.url).pathname);
export const OUT = path.join(HERE, 'out');
fs.mkdirSync(OUT, {recursive: true});

let ipSeq = Math.floor(Math.random() * 200) * 256;
/** A unique cf-connecting-ip per request (10.77.x.y), so no lockout reaches other reviewers. */
export const nextIp = () => {
  ipSeq = (ipSeq + 1) % 65000;
  return `10.77.${Math.floor(ipSeq / 256)}.${ipSeq % 256}`;
};

export class Client extends BaseClient {
  constructor(label = 'anon') {
    super();
    this.label = label;
    this.fixedIp = null;
  }
  async req(method, p, body, extra = {}) {
    const headers = {'cf-connecting-ip': this.fixedIp || nextIp(), ...(extra.headers || {})};
    const t0 = performance.now();
    const r = await super.req(method, p, body, {...extra, headers});
    r.ms = Math.round(performance.now() - t0);
    return r;
  }
  async signIn(email) {
    this.email = email;
    this.fixedIp = nextIp();
    await super.signIn(email);
    this.fixedIp = null;
    return this;
  }
}

/** Fully raw request (no cookies unless given), for content-type and header games. */
export async function rawReq(method, p, {headers = {}, body} = {}) {
  const url = p.startsWith('http') ? p : `${BASE_URL}${p.startsWith('/site-api') ? '' : '/site-api'}${p}`;
  const t0 = performance.now();
  const res = await fetch(url, {method, headers: {'cf-connecting-ip': nextIp(), ...headers}, body, redirect: 'manual', duplex: 'half'});
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return {status: res.status, json, text, headers: res.headers, ms: Math.round(performance.now() - t0)};
}

export async function db() {
  const base = fs.readFileSync(`${S}/.dbbase`, 'utf8').trim();
  const c = new pg.Client({connectionString: `${base}/${process.env.AUDIT_DB}`});
  await c.connect();
  return c;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function saveJson(name, data) {
  fs.writeFileSync(path.join(OUT, name), JSON.stringify(data, null, 1));
}
export function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(OUT, name), 'utf8'));
}

/** Server log of the attack server (astro dev --json). */
export const SERVER_LOG = `${S}/repo2/.astro/dev.log`;
export function logSize() {
  try { return fs.statSync(SERVER_LOG).size; } catch { return 0; }
}
export function logSince(offset) {
  try {
    const fd = fs.openSync(SERVER_LOG, 'r');
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return buf.toString('utf8');
  } catch { return ''; }
}

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_KEYS = /"(password_?hash|passwordHash|token_?hash|tokenHash|totp\w*|secret\w*|refresh\w*|sealed\w*|session_?version|codeHash|code_hash)"\s*:/i;

/** Problems a response shows by itself. */
export function inspect(r, {viewerEmail, allowEmails = false} = {}) {
  const notes = [];
  if (r.status >= 500) notes.push(`5xx:${r.status}`);
  if (r.status >= 400 && r.status !== 405) {
    const j = r.json;
    if (!j || typeof j.error !== 'string' || typeof j.message !== 'string') notes.push('error-format');
    else if (r.status === 422 && (!j.fields || typeof j.fields !== 'object')) notes.push('422-no-fields');
  }
  if (r.text.length > 200_000) notes.push(`big:${r.text.length}`);
  if (SECRET_KEYS.test(r.text)) notes.push('secret-key-in-body');
  if (!allowEmails) {
    const emails = [...new Set(r.text.match(EMAIL_RE) || [])].filter(e => e !== viewerEmail);
    if (emails.length) notes.push(`emails:${emails.slice(0, 3).join(',')}`);
  }
  const cors = r.headers?.get?.('access-control-allow-origin');
  if (cors) notes.push(`cors:${cors}`);
  return notes;
}

/** Fingerprint of everything that belongs to the given workspaces/users (detects side effects). */
export async function fingerprintSql(client) {
  const {rows} = await client.query(`select table_name, array_agg(column_name::text) cols from information_schema.columns
    where table_schema='public' group by table_name`);
  const parts = [];
  const skip = new Set(['refresh_tokens', 'login_attempts', 'audit_events', '_prisma_migrations', 'job_deliveries', 'idempotency_keys']);
  for (const {table_name: t, cols} of rows) {
    if (skip.has(t)) continue;
    let where = null;
    if (cols.includes('workspace_id')) where = `workspace_id = any($1::int[])`;
    else if (t === 'workspaces') where = `id = any($1::int[])`;
    else if (cols.includes('user_id')) where = `user_id = any($2::int[])`;
    else if (cols.includes('comment_id')) where = `comment_id in (select id from comments where workspace_id = any($1::int[]))`;
    else if (cols.includes('message_id')) where = `message_id in (select id from messages where workspace_id = any($1::int[]))`;
    else if (cols.includes('card_id')) where = `card_id in (select id from cards where workspace_id = any($1::int[]))`;
    else if (cols.includes('board_id')) where = `board_id in (select id from boards where workspace_id = any($1::int[]))`;
    else if (t === 'users') where = `id = any($2::int[])`;
    if (!where) continue;
    const drop = t === 'users' ? ` - 'last_login_at' - 'updated_at'` : '';
    parts.push(`select '${t}' t, count(*) n, md5(coalesce(string_agg((to_jsonb(x)${drop})::text, '|' order by (to_jsonb(x))::text), '')) h from "${t}" x where ${where}`);
  }
  return parts.join('\nunion all\n');
}

export async function fingerprint(client, sql, wsIds, userIds) {
  const {rows} = await client.query(sql, [wsIds, userIds]);
  return Object.fromEntries(rows.map(r => [r.t, `${r.n}:${r.h}`]));
}
export function diffPrints(a, b) {
  return Object.keys(b).filter(k => a[k] !== b[k]);
}
