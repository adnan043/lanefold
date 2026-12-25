// A realistic signed-in person on the Kanban app, at the app's OWN polling rhythm.
// Needs tests/load/.fixtures.json from seed.mjs (local only).
//
//   k6 run -e SCENARIO=hot|spread -e VUS=50 [-e RAMP=1m -e HOLD=3m] tests/load/app-user.js
//
// Each virtual user (VU) is one test account, signed in ONCE (its cookie jar kept, refreshed on 401), and runs the
// timers the browser runs for an active person with realtime off, the busiest case (src/app/use-board-sync.ts,
// src/app/notifications/bell.tsx; with realtime on both drop to the SAFETY_POLL_MS safety poll in src/app/live.ts):
//   board sync   GET /boards/:id/changes?since=rev     every 5 s
//   bell         GET /notifications/unread-count       every 30 s
// plus ONE action every 3-10 s (think time): 75% reads, 25% card writes.
//
// Real-time measurement (same machine clock for writer and reader):
//   board_sync_ms   card title carries "t=<ms> v=<vu>": time from the write to the poll that delivers it to ANOTHER VU
import http from 'k6/http';
import exec from 'k6/execution';
import {check, sleep} from 'k6';
import {Counter, Trend} from 'k6/metrics';

const F = JSON.parse(open('./.fixtures.json'));
const BASE = F.baseUrl;
const API = `${BASE}/site-api`;
const SCENARIO = __ENV.SCENARIO || 'spread';
if (!['hot', 'spread'].includes(SCENARIO)) throw new Error('SCENARIO must be hot or spread');
const VUS = Number(__ENV.VUS || 10);
if (VUS > F.users.length) throw new Error(`VUS=${VUS} but only ${F.users.length} test users were seeded`);

export const options = {
  scenarios: {
    users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        {duration: __ENV.RAMP || '1m', target: VUS},
        {duration: __ENV.HOLD || '3m', target: VUS},
        {duration: '20s', target: 0},
      ],
      gracefulRampDown: '15s',
    },
  },
  noCookiesReset: true,
  discardResponseBodies: false,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  // The first entry of the two http lists is a STOP condition (abort: errors over 5 %, p95 over 3 s, judged after a
  // minute of data); every other entry is a TARGET, reported pass/fail without stopping the run.
  thresholds: {
    'http_req_failed{kind:app}': [{threshold: 'rate<0.05', abortOnFail: true, delayAbortEval: '1m'}, 'rate<0.01'],
    'http_req_duration{kind:app}': [{threshold: 'p(95)<3000', abortOnFail: true, delayAbortEval: '1m'}, 'p(95)<500', 'p(99)<1000'],
    board_sync_ms: ['p(95)<6000'],
    'http_reqs{kind:app}': ['count>=0'],
    'http_req_failed{kind:auth}': ['rate>=0'],
    'http_req_duration{kind:auth}': ['max>=0'],
  },
};
// Sub-metrics for the report (always pass): failures by operation, timings by kind of request and by endpoint.
const OPS = ['login', 'read', 'filter', 'sync', 'card-create', 'card-move', 'card-edit', 'card-assign', 'card-archive'];
for (const op of OPS) {
  options.thresholds[`op_failed{op:${op}}`] = ['count>=0'];
  options.thresholds[`http_req_duration{op:${op}}`] = ['max>=0'];
  options.thresholds[`http_reqs{op:${op}}`] = ['count>=0'];
}
for (const name of ['GET /boards/:id', 'GET /boards/:id/changes', 'GET /notifications/unread-count', 'POST /cards/:id/move', 'POST /lanes/:id/cards', 'PATCH /cards/:id', 'GET /cards/:id/detail', 'GET /workspaces/:id/search']) {
  options.thresholds[`http_req_duration{name:${name}}`] = ['max>=0'];
}

const boardSync = new Trend('board_sync_ms', true);
const opFail = new Counter('op_failed');
const cardWrites = new Counter('card_writes_ok');
const laneFull = new Counter('lane_full');
const cardGone = new Counter('card_gone');

/* ------------------------------------------------------------------------------------------- per-VU state */
let me = null; // {email, id, ...}
let ctx = null; // {workspaceId, board: {id, lanes}}
let started = 0;
let rev = '0';
let cards = new Map(); // cardId -> laneId
let seenWrites = new Set(); // "<cardId>:<t>"
let logged = 0; // errors printed by this VU (a few, to see why)
const next = {board: 0, bell: 0, action: 0};

const csrf = () => (http.cookieJar().cookiesForURL(BASE).site_csrf || [])[0] || '';
const OK = http.expectedStatuses({min: 200, max: 299});
const OK_OR_FULL = http.expectedStatuses({min: 200, max: 299}, 409);
// A card another VU just archived answers 404: correct, and what a real board sees in a race. Counted as card_gone.
const CARD_OK = http.expectedStatuses({min: 200, max: 299}, 404);
const CARD_OK_OR_FULL = http.expectedStatuses({min: 200, max: 299}, 404, 409);

function req(method, path, body, name, op, expected = OK) {
  const params = {
    headers: {Origin: BASE, 'x-csrf-token': csrf(), ...(body === undefined ? {} : {'Content-Type': 'application/json'})},
    tags: {kind: 'app', name, op},
    responseCallback: expected,
    timeout: '20s',
  };
  const payload = body === undefined ? null : JSON.stringify(body);
  let res = http.request(method, `${API}${path}`, payload, params);
  if (res.status === 401) {
    // Access token ran out (10 min): refresh once, as the browser does.
    http.post(`${API}/auth/refresh`, null, {headers: {Origin: BASE, 'x-csrf-token': csrf()}, tags: {kind: 'auth', name: 'refresh'}});
    res = http.request(method, `${API}${path}`, payload, params);
  }
  const tolerated = (res.status === 409 && (expected === OK_OR_FULL || expected === CARD_OK_OR_FULL)) || (res.status === 404 && (expected === CARD_OK || expected === CARD_OK_OR_FULL));
  if (res.status === 404 && tolerated) cardGone.add(1);
  if (res.status >= 400 && !tolerated) {
    opFail.add(1, {op});
    if (logged++ < 3) console.warn(`FAIL ${op} ${name} → ${res.status} ${String(res.body || res.error || '').slice(0, 140)}`);
  }
  return res;
}
const json = res => {
  try {
    return res.json();
  } catch {
    return null;
  }
};

function signIn() {
  http.get(`${API}/auth/csrf`, {tags: {kind: 'auth', name: 'csrf'}});
  for (let tries = 0; tries < 20; tries++) {
    const res = http.post(`${API}/auth/login`, JSON.stringify({email: me.email, password: F.password}), {
      headers: {'Content-Type': 'application/json', Origin: BASE, 'x-csrf-token': csrf()},
      tags: {kind: 'auth', name: 'login'},
      responseCallback: http.expectedStatuses(200, 429),
    });
    if (res.status === 200) return true;
    if (res.status !== 429) break;
    sleep(1 + Math.random() * 2);
  }
  opFail.add(1, {op: 'login'});
  return false;
}

/* ------------------------------------------------------------------------------------------- board */
const MARK = /t=(\d{13}) v=(\d+)/;
function note(card, live) {
  cards.set(card.id, card.laneId);
  const m = MARK.exec(card.title || '');
  if (!m) return;
  const key = `${card.id}:${m[1]}`;
  if (seenWrites.has(key)) return;
  if (seenWrites.size > 5000) seenWrites = new Set();
  seenWrites.add(key);
  const t = Number(m[1]);
  // Only another VU's write, made while this VU was already watching.
  if (live && Number(m[2]) !== exec.vu.idInTest && t >= started) boardSync.add(Date.now() - t);
}

function loadBoard() {
  const res = req('GET', `/boards/${ctx.board.id}`, undefined, 'GET /boards/:id', 'read');
  const b = json(res);
  if (res.status !== 200 || !b) return;
  rev = String(b.board?.rev ?? rev);
  cards = new Map();
  for (const lane of b.lanes || []) for (const c of lane.cards || []) note({...c, laneId: lane.id}, false);
}

function pollBoard() {
  const res = req('GET', `/boards/${ctx.board.id}/changes?since=${rev}`, undefined, 'GET /boards/:id/changes', 'sync');
  const d = json(res);
  if (res.status !== 200 || !d) return;
  if (d.truncated) return loadBoard();
  for (const c of d.cards || []) note(c, true);
  for (const id of d.removed || []) cards.delete(id);
  if (BigInt(d.rev) > BigInt(rev)) rev = d.rev;
}

/* ------------------------------------------------------------------------------------------- actions */
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const someCard = () => (cards.size ? pick([...cards.keys()]) : null);
const lanes = () => ctx.board.lanes;
const stamp = () => `t=${Date.now()} v=${exec.vu.idInTest}`;

function readAction() {
  const r = Math.random();
  const card = someCard();
  if (r < 0.25) return loadBoard();
  if (r < 0.6 && card) return req('GET', `/cards/${card}/detail`, undefined, 'GET /cards/:id/detail', 'read', CARD_OK);
  if (r < 0.7) return req('GET', `/workspaces/${ctx.workspaceId}/boards`, undefined, 'GET /workspaces/:id/boards', 'read');
  if (r < 0.8) return req('GET', '/workspaces', undefined, 'GET /workspaces', 'read');
  if (r < 0.9) return req('GET', `/workspaces/${ctx.workspaceId}/search?q=seed`, undefined, 'GET /workspaces/:id/search', 'filter');
  return req('GET', `/lanes/${pick(lanes())}/cards`, undefined, 'GET /lanes/:id/cards', 'read');
}

function writeAction() {
  const r = Math.random();
  const card = someCard();
  let res;
  if (r < 0.2 || !card) {
    res = req('POST', `/lanes/${pick(lanes())}/cards`, {title: `LT card ${stamp()}`}, 'POST /lanes/:id/cards', 'card-create', OK_OR_FULL);
    if (res.status === 409) laneFull.add(1);
    const items = json(res)?.items;
    if (items) for (const c of items) cards.set(c.id, c.laneId);
  } else if (r < 0.5) {
    res = req('POST', `/cards/${card}/move`, {laneId: pick(lanes()), afterId: null}, 'POST /cards/:id/move', 'card-move', CARD_OK_OR_FULL);
    if (res.status === 409) laneFull.add(1);
  } else if (r < 0.7) {
    res = req('PATCH', `/cards/${card}`, {title: `LT edit ${stamp()}`}, 'PATCH /cards/:id', 'card-edit', CARD_OK);
  } else if (r < 0.85) {
    const who = F.users[Math.floor(Math.random() * Math.min(VUS, F.users.length))];
    const sameWs = SCENARIO === 'hot' || who.spread.workspaceId === ctx.workspaceId;
    res = req('PUT', `/cards/${card}/members/${sameWs ? who.id : me.id}`, undefined, 'PUT /cards/:id/members/:userId', 'card-assign', CARD_OK);
  } else {
    res = req('POST', `/cards/${card}/archive`, undefined, 'POST /cards/:id/archive', 'card-archive', CARD_OK);
    if (res.status < 300) cards.delete(card);
  }
  // A 404 on a card someone else just archived is what a real board sees too: drop it locally.
  if (res && res.status === 404 && card) cards.delete(card);
  if (res && res.status < 300) cardWrites.add(1);
}

/* ------------------------------------------------------------------------------------------- the VU loop */
function setup1() {
  me = F.users[(exec.vu.idInTest - 1) % F.users.length];
  ctx =
    SCENARIO === 'hot'
      ? {workspaceId: F.hot.workspaceId, board: F.hot.board}
      : {workspaceId: me.spread.workspaceId, board: me.spread.boards[exec.vu.idInTest % 2]};
  if (!signIn()) return false;
  started = Date.now();
  // Opening the board, as the page does.
  req('GET', '/me', undefined, 'GET /me', 'read');
  loadBoard();
  const t = Date.now();
  next.board = t + 5000 * Math.random();
  next.bell = t + 30000 * Math.random();
  next.action = t + 3000 + Math.random() * 7000;
  return true;
}

export default function () {
  if (!me && !setup1()) {
    me = null;
    sleep(5);
    return;
  }
  const wake = Math.min(next.board, next.bell, next.action);
  const wait = (wake - Date.now()) / 1000;
  if (wait > 0) sleep(wait);
  const now = Date.now();
  if (now >= next.board) {
    pollBoard();
    next.board = Date.now() + 5000;
  }
  if (now >= next.bell) {
    req('GET', '/notifications/unread-count', undefined, 'GET /notifications/unread-count', 'sync');
    next.bell = Date.now() + 30000;
  }
  if (now >= next.action) {
    if (Math.random() < 0.75) readAction();
    else writeAction();
    next.action = Date.now() + 3000 + Math.random() * 7000;
  }
}

export function handleSummary(data) {
  const out = __ENV.OUT || `tests/load/results/${SCENARIO}-${VUS}.json`;
  return {[out]: JSON.stringify(data, null, 1), stdout: ''};
}
