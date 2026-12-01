// OPS: drive the flows that log or send jobs on the ATTACK server, then scan its log for PII / tokens.
// Run: AUDIT_BASE=http://localhost:4398 node docs/audit/evidence/ops/flows-and-logs.mjs
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ||= 'http://localhost:4398';
const {Client} = await import(`${S}/tools/client.mjs`);
const LOG = `${S}/repo2/.astro/dev.log`;
const RUN = Date.now().toString(36);
const mk = (n) => {
  const email = `ops-${n}-${RUN}@audit.example.com`;
  const id = Number(execFileSync('node', ['--import', `${S}/repo/tests/load/lib/ts-hook.mjs`, 'mkuser.mjs', email, `Ops ${n}`],
    {cwd: `${S}/tools`, env: {...process.env, AUDIT_DB: 'audit_attack'}, encoding: 'utf8'}).trim().split('\n').pop());
  return {email, id};
};
const startLine = fs.readFileSync(LOG, 'utf8').split('\n').length;
const A = mk('alice'), B = mk('bob');
const a = await new Client().signIn(A.email), b = await new Client().signIn(B.email);
const out = {};
const ws = (await a.ok('POST', '/workspaces', {name: `Ops ${RUN}`})).workspace.id;
const {board} = await a.ok('POST', `/workspaces/${ws}/boards`, {name: 'Ops board', lanes: ['Todo']});
const full = await a.ok('GET', `/boards/${board.id}`);
const lane = (full.lanes || full.board?.lanes)[0];
const card = (await a.ok('POST', `/lanes/${lane.id}/cards`, {titles: ['Ops card']})).items[0];
// 1) invite by email (job runs inline locally; no RESEND key -> not_configured)
const inv = await a.req('POST', `/workspaces/${ws}/invites`, {role: 'member', expiresInDays: 7, email: `ops-invitee-${RUN}@audit.example.com`, sendEmail: true});
out.invite = {status: inv.status, emailStatus: inv.json?.emailStatus, hasPreview: !!inv.json?.emailPreview};
// 2) a timed due date on the card -> one due-reminder-at job
const now = new Date(); const day = new Date(now.getTime() + 2 * 86400e3);
const dueDate = day.toISOString().slice(0, 10);
const dueAt = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 12, 0)).toISOString();
const p = await a.req('PATCH', `/cards/${card.id}/details`, {dueDate, dueAt, dueRemindMinutes: 60});
out.cardDue = p.status;
// 3) 20 checklist items with one due time -> 20 sendJob calls in one burst (Promise.all)
const {checklist} = await a.ok('POST', `/cards/${card.id}/checklists`, {title: 'Burst'});
const texts = Array.from({length: 20}, (_, i) => `step ${i + 1}`);
const it = await a.req('POST', `/checklists/${checklist.id}/items`, {texts, dueDate, dueAt, dueRemindMinutes: 15});
out.items = it.status;
// 4) error path: a 404 / validation, and an unknown public board token
out.publicBadToken = (await a.req('GET', '/public/boards/pb_this-is-a-fake-token-for-ops-audit')).status;
await new Promise(r => setTimeout(r, 3000));
const lines = fs.readFileSync(LOG, 'utf8').split('\n').slice(startLine - 1).filter(Boolean);
const text = lines.map(l => { try { const m = JSON.parse(l).message; try { return JSON.parse(m).message; } catch { return m; } } catch { return l; } });
out.logLines = text.length;
out.jobLines = text.filter(t => t.includes('[jobs]')).map(t => t.replace(/local_[a-z0-9]+/g, 'local_…'));
out.emailInLog = text.filter(t => /@audit\.example\.com/.test(t)).map(t => t.replace(/[\w.+-]+@audit\.example\.com/g, '<email>').slice(0, 120));
out.tokenInLog = text.filter(t => /token=|\biv_|code: \d{6}/.test(t)).map(t => t.replace(/(token=)[\w-]+/g, '$1<redacted>').replace(/code: \d+/, 'code: <redacted>').slice(0, 160));
out.consoleErrors = text.filter(t => /failed|error|not sent/i.test(t)).map(t => t.slice(0, 200));
console.log(JSON.stringify(out, null, 2));
