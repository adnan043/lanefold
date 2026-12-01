// Authorization matrix: every object-scoped Site API route x wrong actor, on the ATTACK server.
//   node docs/audit/evidence/sec/authz/matrix.mjs   (after world.mjs + world2.mjs)  -> out/matrix.jsonl, out/matrix.md
import fs from 'node:fs';
import {Client} from '../../api/lib.mjs';
import {extract, paramValue, validBody, DESTRUCTIVE} from '../../api/routes.mjs';
const OUT = new URL('./out/', import.meta.url).pathname;
const W = JSON.parse(fs.readFileSync(OUT + 'world.json', 'utf8'));
const GLOBAL = /^\/(auth|admin|checkout|memberships|site|health|me)\b|^\/(workspaces|my-day|notifications|notifications\/[a-z-]+|chat\/pulse|preferences|billing\/[a-z-]+|billing\/plans\/:plan|guest-boards|cards\/refs|user-search|account\/delete-preflight|invites\/accept|morning-digest|notification-email|workspaces\/archived|public\/boards\/:token)$/;
const routes = extract().filter(r => !GLOBAL.test(r.path) && !r.where.startsWith('removed') && !r.path.startsWith('/public/'));
const actors = {}; for (const n of ['out','b-own','ex','a-mem','guest','a-view']) actors[n] = await new Client(n).signIn(`sec-${n}@audit.example.com`);
const f = {userA: W.users['a-own'], userC: W.users['a-mem3'], userVictim: W.users['a-mem3']};
const base = (b, extra = {}) => ({...b, template: W.template, joinLink: W.joinLink, invite: W.invite, accessRequest: W.accessRequest,
  notification: W.notificationOwn, conversation: W.general, message: W.generalMsg, privBoard: W.B.board, ...extra});
const isWs = p => p.startsWith('/workspaces/') || p.startsWith('/card-templates');
const isConv = p => /^\/(conversations|messages|chat\/attachments)/.test(p);
const isBoardish = p => !isWs(p) && !isConv(p) && !p.startsWith('/access-requests') && !p.startsWith('/notifications');
const scenarios = [
  {id: 'S1', actor: 'out', w: base(W.pub), what: 'unrelated user -> workspace A objects', pick: () => true, expect: () => 404},
  {id: 'S2', actor: 'b-own', w: base(W.pub), what: 'owner of workspace B -> workspace A objects', pick: () => true, expect: () => 404},
  {id: 'S3', actor: 'ex', w: base(W.pub), what: 'removed ex-member -> workspace A objects', pick: () => true, expect: () => 404},
  {id: 'S4', actor: 'a-mem', w: base(W.priv), what: 'workspace member -> private board (no seat)', pick: r => isBoardish(r.path), expect: () => 404},
  {id: 'S5', actor: 'guest', w: base(W.pub), what: 'board guest (seat on another board) -> workspace board + workspace routes', pick: () => true, expect: () => 404},
  {id: 'S6', actor: 'a-mem', w: base({...W.pub, ...W.inbox}), what: "workspace member -> another member's Inbox board", pick: r => isBoardish(r.path), expect: () => 404},
  {id: 'S7', actor: 'a-mem', w: base(W.pub, {conversation: W.dm, message: W.dmMsg}), what: 'member -> DM between two others', pick: r => isConv(r.path), expect: () => 404},
  {id: 'S8', actor: 'a-mem', w: base(W.pub, {conversation: W.group, message: W.groupMsg}), what: 'member -> group chat not in', pick: r => isConv(r.path), expect: () => 404},
  {id: 'S9', actor: 'a-view', w: base(W.pub), what: 'workspace viewer -> writes on a workspace board / admin routes', pick: r => r.method !== 'GET' && !isConv(r.path), expect: () => 403},
  {id: 'S10', actor: 'a-mem', w: base(W.pub), what: 'workspace member -> admin-only workspace routes', pick: r => r.method !== 'GET' && isWs(r.path) || /audit|billing|join-links|invites/.test(r.path), expect: () => 403},
];
const only = process.argv[2];
const lines = []; const out = fs.createWriteStream(OUT + 'matrix.jsonl', {flags: only ? 'a' : 'w'});
for (const s of scenarios) {
  if (only && !only.split(',').includes(s.id)) continue;
  const list = routes.filter(s.pick).sort((a, b) => (DESTRUCTIVE.has(`${a.method} ${a.path}`) ? 1 : 0) - (DESTRUCTIVE.has(`${b.method} ${b.path}`) ? 1 : 0));
  for (const r of list) {
    const segs = r.path.split('/');
    const p = segs.map((seg, i) => seg.startsWith(':') ? encodeURIComponent(paramValue(r, seg.slice(1), segs[i - 1], s.w, f)) : seg).join('/');
    const EX = {
      'POST /cards/:id/move-to-board': {boardId: s.w.privBoard, laneId: W.B.lane},
      'POST /cards/:id/copy-to-board': {boardId: s.w.privBoard, laneId: W.B.lane},
      'POST /workspaces/:id/archive': {confirmName: 'x'},
      'PUT /lanes/:id/prefs': {pinned: true},
      'POST /boards/:id/import/trello/cards': {importId: 'imp-auditfuzz-000000001', cards: [{ext: 'c1', lane: 'l1', title: 'x', desc: '', due: null, done: false, labels: [], checklists: [], comments: [], links: []}]},
    };
    let body = r.method === 'GET' || r.method === 'DELETE' && !/reactions/.test(r.path) ? undefined : validBody(r, s.w, f, EX);
    const res = await actors[s.actor].req(r.method, p, body);
    const exp = s.expect(r);
    const verdict = res.status === exp ? 'ok' : res.status < 300 ? 'BREACH' : res.status === 403 && exp === 404 ? 'oracle-403' : res.status === 404 && exp === 403 ? 'hides-404' : 'other';
    const row = {s: s.id, actor: s.actor, route: `${r.method} ${r.path}`, url: `${r.method} ${p}`, exp, got: res.status, err: res.json?.error ?? null, verdict, body: res.status < 300 ? res.text.slice(0, 300) : undefined};
    out.write(JSON.stringify(row) + '\n'); lines.push(row);
    if (verdict !== 'ok') console.log(s.id, verdict, row.url, res.status, res.text.slice(0, 160));
  }
}
out.end();
const by = {}; for (const l of lines) { const k = `${l.s}|${l.verdict}`; by[k] = (by[k] || 0) + 1; }
console.log(by);
