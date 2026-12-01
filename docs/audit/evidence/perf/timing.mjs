// Route timing + DB statements per request (audit PERF). Local numbers only: NOT production numbers.
//   AUDIT_BASE=http://localhost:4396 N=15 COUNT_SQL=1 node timing.mjs > timing-<server>.json
// COUNT_SQL=1 needs `ALTER DATABASE audit_live SET log_min_duration_statement = 0` beforehand (reset after): each
// request is bracketed by marker queries on our own connection, and the server's statements between the markers are
// read back from `docker logs lanefold-pg`. Statement intervals [end - duration, end] that overlap are one parallel
// round trip; the number of non-overlapping groups is the sequential round-trip count. Minimum over 3 runs (other
// reviewers share audit_live, so foreign statements can only add, never remove).
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const pg = (await import(`${S}/repo/node_modules/pg/lib/index.js`)).default;
const fx = JSON.parse(readFileSync(new URL('./fixtures.json', import.meta.url)));
const N = Number(process.env.N || 15);
const COUNT = process.env.COUNT_SQL === '1';

const c = await new Client().signIn('perf-owner@audit.example.com');
const board = await c.ok('GET', `/boards/${fx.boardId}`);
const rev = Number(board.board.rev);
const lane = fx.lanes[3];
const firstLane = board.lanes?.find(l => l.id === lane);
const msgs = await c.ok('GET', `/conversations/${fx.conversationId}/messages`);
const oldest = msgs.items?.length ? Math.min(...msgs.items.map(m => Number(m.seq))) : 1950;

const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const routesAll = [
  ['board open', `/boards/${fx.boardId}`],
  ['board rev', `/boards/${fx.boardId}/rev`],
  ['changes (none)', `/boards/${fx.boardId}/changes?since=${rev}`],
  ['changes (since rev-50)', `/boards/${fx.boardId}/changes?since=${rev - 50}`],
  ['changes (since 0)', `/boards/${fx.boardId}/changes?since=0`],
  ['lane load more', `/lanes/${lane}/cards`],
  ['card detail', `/cards/${fx.cardIds[1]}/detail`],
  ['chat pulse', `/chat/pulse`],
  ['messages newest page', `/conversations/${fx.conversationId}/messages`],
  ['messages older page', `/conversations/${fx.conversationId}/messages?before=${oldest}`],
  ['messages after (none new)', `/conversations/${fx.conversationId}/messages?after=2000`],
  ['conversations list', `/workspaces/${fx.workspaceId}/conversations`],
  ['my-day', `/my-day`],
  ['search "perf"', `/workspaces/${fx.workspaceId}/search?q=perf`],
  ['search "zzzz" (no hit)', `/workspaces/${fx.workspaceId}/search?q=zzzz`],
  ['notifications list', `/notifications`],
  ['notifications unread-count', `/notifications/unread-count`],
  ['workspace boards', `/workspaces/${fx.workspaceId}/boards`],
  ['me', `/me`],
  ['export.json', `/boards/${fx.boardId}/export.json`],
  ['export.csv', `/boards/${fx.boardId}/export.csv`],
];

const routes = routesAll.filter(([n]) => !ONLY || ONLY.test(n));
let db;
if (COUNT) {
  db = new pg.Client({connectionString: readFileSync(`${S}/.dbbase`, 'utf8').trim() + '/audit_live'});
  await db.connect();
}
const pct = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))];

function statementsBetween(since, a, b) {
  const log = execFileSync('sh', ['-c', 'docker logs --tail 6000 lanefold-pg 2>&1'], {encoding: 'utf8', maxBuffer: 64 << 20});
  return log;
}
function parse(log, a, b) {
  const lines = log.split('\n');
  const start = lines.findIndex(l => l.includes(`perfmark-${a}`));
  const end = lines.findIndex((l, i) => i > start && l.includes(`perfmark-${b}`));
  if (start < 0 || end < 0) return null;
  const stmts = [];
  for (const l of lines.slice(start + 1, end)) {
    const m = l.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) \S+ \[(\d+)\] LOG:\s+duration: ([\d.]+) ms\s+(execute [^:]*|statement): (.*)$/);
    if (!m) continue;
    if (/perfmark/.test(m[5])) continue;
    const endMs = Date.parse(m[1].replace(' ', 'T') + 'Z');
    const dur = Number(m[3]);
    stmts.push({pid: m[2], start: endMs - dur, end: endMs, sql: m[5].slice(0, 120)});
  }
  stmts.sort((x, y) => x.start - y.start);
  let trips = 0, curEnd = -Infinity;
  for (const s of stmts) {
    if (s.start > curEnd + 0.5) trips++;
    curEnd = Math.max(curEnd, s.end);
  }
  return {statements: stmts.length, trips, sql: stmts.map(s => s.sql)};
}

const out = [];
for (const [name, path] of routes) {
  await c.req('GET', path); // warm (isolate, caches)
  const times = [];
  let bytes = 0, status = 0;
  for (let i = 0; i < N; i++) {
    const t = performance.now();
    const r = await c.req('GET', path);
    times.push(performance.now() - t);
    bytes = r.text.length;
    status = r.status;
  }
  const row = {name, path: path.replace(/\d+/g, ':n'), status, bytes, n: N, medianMs: +pct(times, 0.5).toFixed(1), p95Ms: +pct(times, 0.95).toFixed(1), maxMs: +Math.max(...times).toFixed(1)};
  if (COUNT) {
    let best = null;
    for (let k = 0; k < 3; k++) {
      const since = new Date(Date.now() - 2000).toISOString();
      const a = `${Date.now()}a${k}`, b = `${Date.now()}b${k}`;
      await db.query(`SELECT 'perfmark-${a}'`);
      await new Promise(r => setTimeout(r, 30));
      await c.req('GET', path);
      await new Promise(r => setTimeout(r, 60));
      await db.query(`SELECT 'perfmark-${b}'`);
      await new Promise(r => setTimeout(r, 150));
      const p = parse(statementsBetween(since), a, b);
      if (p && (!best || p.statements < best.statements)) best = p;
    }
    row.dbStatements = best?.statements ?? null;
    row.dbRoundTrips = best?.trips ?? null;
    row.sql = best?.sql;
  }
  out.push(row);
  console.error(`${name.padEnd(28)} ${String(status).padEnd(4)} ${String(bytes).padStart(8)}B  med ${row.medianMs}ms p95 ${row.p95Ms}ms` + (COUNT ? `  stmts ${row.dbStatements} trips ${row.dbRoundTrips}` : ''));
}
console.log(JSON.stringify({base: process.env.AUDIT_BASE || 'http://localhost:4399', at: new Date().toISOString(), fixtures: {lanes: 10, cardsPerLane: 100, messages: 2000, notifications: 300}, rows: out}, null, 1));
if (db) await db.end();
