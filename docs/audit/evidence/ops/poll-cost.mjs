// OPS: database statements per polled request, measured as the change in pg_stat_database.xact_commit (each
// autocommitted statement is one transaction) on audit_attack, minus the background rate of other traffic measured
// just before. Run: node docs/audit/evidence/ops/poll-cost.mjs <email> <boardId>
import {execFileSync} from 'node:child_process';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE = 'http://localhost:4398';
const {Client} = await import(`${S}/tools/client.mjs`);
const xacts = () => Number(execFileSync('docker', ['exec', 'lanefold-pg', 'psql', '-U', 'postgres', '-d', 'audit_attack', '-Atc',
  "select xact_commit + xact_rollback from pg_stat_database where datname = 'audit_attack'"], {encoding: 'utf8'}).trim());
const c = await new Client().signIn(process.argv[2]);
const boardId = process.argv[3];
const board = await c.ok('GET', `/boards/${boardId}`);
const rev = board.board?.rev ?? board.rev;
const N = 60;
async function measure(label, fn) {
  const n0 = xacts(); const t0 = Date.now(); await new Promise(r => setTimeout(r, 4000)); const noise = (xacts() - n0 - 1) / (Date.now() - t0);
  const a = xacts(); const s = Date.now();
  for (let i = 0; i < N; i++) { const r = await fn(); if (r.status !== 200) throw new Error(`${label} ${r.status}`); }
  const ms = Date.now() - s; const raw = xacts() - a - 1;
  console.log(`${label}: ${((raw - noise * ms) / N).toFixed(2)} statements/request (raw ${raw} over ${N} requests in ${ms} ms; background ${(noise * 1000).toFixed(1)}/s)`);
}
await measure('GET /boards/:id/changes (nothing moved)', () => c.req('GET', `/boards/${boardId}/changes?since=${rev}`));
await measure('GET /chat/pulse', () => c.req('GET', '/chat/pulse'));
await measure('GET /notifications/unread-count', () => c.req('GET', '/notifications/unread-count'));
await measure('GET /site-api/health', () => c.req('GET', '/health'));
