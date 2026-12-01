// The API fuzz harness. For EVERY Site API route: unauthenticated, valid, another tenant (IDOR spot check), bad path
// ids, bad query values, malformed JSON, wrong Content-Type, over-64 KB bodies, extra / missing / wrong-typed fields
// and poison strings. Records status, time, size, error format, leaks and 5xx (with the server log line), and a
// fingerprint of the fuzzing users' data around every group of requests that MUST fail (side effects before
// validation). Usage (after fixtures.mjs):
//   node fuzz.mjs [--only <substring>] [--quick]
// Output: out/results.jsonl, out/side-effects.json; summarise with summarize.mjs.
import fs from 'node:fs';
import path from 'node:path';
import {Client, rawReq, db, inspect, fingerprintSql, fingerprint, diffPrints, loadJson, OUT, logSize, logSince, sleep, BASE_URL} from './lib.mjs';
import {extract, paramValue, validBody, DESTRUCTIVE, GLOBAL, THROTTLE, who} from './routes.mjs';

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const destructiveOnly = args.includes('--destructive-only');
const f = loadJson('fixtures.json');
const routes = extract().filter(r => !only || `${r.method} ${r.path}`.includes(only));

const users = {
  A: await new Client('A').signIn('api-a@audit.example.com'),
  B: await new Client('B').signIn('api-b@audit.example.com'),
  Z: await new Client('Z').signIn('api-z@audit.example.com'),
  admin: await new Client('admin').signIn('api-admin@audit.example.com'),
};
const pg = await db();
const fpSql = await fingerprintSql(pg);
const WS = [f.A.ws, f.B.ws];
const UIDS = [f.userA, f.userB, f.userC, f.userZ, f.userVictim];
const fp = () => fingerprint(pg, fpSql, WS, UIDS);

const resultsFile = path.join(OUT, destructiveOnly ? 'results-destructive.jsonl' : only ? `results-${only.replace(/\W+/g, '_')}.jsonl` : 'results.jsonl');
// Access tokens live 10 minutes: refresh every signed-in user before each route.
let lastRefresh = Date.now();
async function keepAlive() {
  if (Date.now() - lastRefresh < 240_000) return;
  lastRefresh = Date.now();
  for (const [k, cl] of Object.entries(users)) {
    const r = await cl.req('POST', '/auth/refresh', {});
    if (r.status !== 200) users[k] = await new Client(k).signIn(cl.email).catch(() => cl);
  }
}
fs.writeFileSync(resultsFile, '');
const sideEffects = [];

const BAD_IDS = ['abc', '-1', '1.5', '99999999999999999999', '%00'];
const BAD_Q = ['-1', 'abc', '99999999999999999999', 'x'.repeat(10_000)];
const Q_KEYS = ['limit', 'before', 'since', 'cursor', 'q', 'ids'];
const POISON = {
  nul: 'a\u0000b',
  surrogate: 'a\ud800b',
  rtlzw: '‮evil​‏⁦x',
  s10k: 'x'.repeat(10_000),
};
const WRONG = {num: 1, huge: 2 ** 53, numstr: '12', arr: [], obj: {}, nul: null};

function fill(route, w, override = {}) {
  let i = 0;
  return route.path.replace(/:(\w+)/g, (m, name, off) => {
    const seg = route.path.slice(0, off).split('/').filter(Boolean).at(-1);
    const v = name in override ? override[name] : paramValue(route, name, seg, w, f);
    i++;
    return encodeURI(String(v)).replace(/%25/g, '%');
  });
}

function record(route, probe, r, extra = {}) {
  const viewerEmail = probe.as ? users[probe.as]?.email : undefined;
  const notes = r.status ? inspect(r, {viewerEmail, allowEmails: route.path.startsWith('/admin') && probe.as === 'admin'}) : ['network-error'];
  const items = Array.isArray(r.json?.items) ? r.json.items.length : undefined;
  const row = {
    route: `${route.method} ${route.path}`, where: route.where, probe: probe.name, as: probe.as || 'anon', status: r.status, ms: r.ms,
    size: r.text?.length ?? 0, items, notes, ...extra,
  };
  if (r.status >= 500 || notes.some(n => n.startsWith('emails') || n.startsWith('secret'))) row.excerpt = r.text?.slice(0, 300);
  fs.appendFileSync(resultsFile, JSON.stringify(row) + '\n');
  return row;
}

async function send(route, probe) {
  const throttle = THROTTLE[`${route.method} ${route.path}`];
  if (throttle) await sleep(throttle);
  const w = probe.world || f.A;
  const url = fill(route, w, probe.params) + (probe.query || '');
  const before = logSize();
  let r;
  try {
    if (probe.raw !== undefined || probe.ctype !== undefined || !probe.as) {
      const cl = probe.as ? users[probe.as] : null;
      const headers = {Origin: BASE_URL, ...(probe.headers || {})};
      if (cl) {
        headers.Cookie = cl.cookieHeader();
        if (route.method !== 'GET') headers['x-csrf-token'] = cl.jar.get('site_csrf') || '';
      }
      if (probe.ctype) headers['Content-Type'] = probe.ctype;
      const body = route.method === 'GET' ? undefined : typeof probe.raw === 'function' ? probe.raw() : probe.raw !== undefined ? probe.raw : probe.body !== undefined ? JSON.stringify(probe.body) : undefined;
      if (!probe.as && body !== undefined && !probe.ctype) headers['Content-Type'] = 'application/json';
      r = await rawReq(route.method, url, {headers, body});
    } else {
      r = await users[probe.as].req(route.method, url, route.method === 'GET' ? undefined : probe.body);
    }
  } catch (e) {
    r = {status: 0, text: String(e), ms: 0};
  }
  let log;
  if (r.status >= 500) {
    await sleep(150);
    log = logSince(before).split('\n').filter(l => /site-api|Error|error/.test(l)).slice(0, 6).map(l => l.slice(0, 400));
  }
  return {r, row: record(route, probe, r, log ? {log} : {})};
}

function probesFor(route) {
  const key = `${route.method} ${route.path}`;
  const as = who(route);
  const w = f.A;
  const valid = validBody(route, w, f);
  const hasParams = route.path.includes(':');
  const write = route.method !== 'GET';
  const mustFail = [];
  const maySucceed = [];
  mustFail.push({name: 'unauth', as: null, body: valid});
  if (hasParams && !route.path.startsWith('/admin') && !route.path.startsWith('/checkout') && !route.path.startsWith('/public')) {
    mustFail.push({name: 'idor:B-on-A', as: 'B', body: valid});
  }
  if (route.path.startsWith('/admin') || GLOBAL.has(key) || route.path === '/billing/workspaces') mustFail.push({name: 'non-admin', as: 'A', body: valid});
  for (const m of route.path.matchAll(/:(\w+)/g)) {
    for (const v of BAD_IDS) mustFail.push({name: `id:${m[1]}=${decodeURIComponent(v).slice(0, 20)}`, as, body: valid, params: {[m[1]]: v}});
  }
  if (!write) {
    maySucceed.push({name: 'valid', as});
    for (const k of Q_KEYS) for (const v of BAD_Q) maySucceed.push({name: `q:${k}=${decodeURIComponent(v).slice(0, 12)}`, as, query: `?${k}=${v}`});
    maySucceed.push({name: 'q:limit=100000', as, query: '?limit=100000'});
    maySucceed.push({name: 'q:repeat', as, query: '?limit=1&limit=2&before=1&before=x'});
    return {mustFail, maySucceed};
  }
  if (route.method === 'DELETE') {
    maySucceed.push({name: 'valid', as, body: Object.keys(valid).length ? valid : undefined});
    return {mustFail, maySucceed};
  }
  // Body shape attacks: all must fail (or be ignored without effect when the route takes no body).
  const takesBody = Object.keys(valid).length > 0;
  const bodyFail = takesBody ? mustFail : maySucceed;
  bodyFail.push({name: 'malformed-json', as, raw: '{"a":', ctype: 'application/json'});
  bodyFail.push({name: 'json-array', as, raw: '[]', ctype: 'application/json'});
  bodyFail.push({name: 'json-string', as, raw: '"s"', ctype: 'application/json'});
  bodyFail.push({name: 'json-null', as, raw: 'null', ctype: 'application/json'});
  bodyFail.push({name: 'json-number', as, raw: '123', ctype: 'application/json'});
  bodyFail.push({name: 'empty-body-json-ct', as, raw: '', ctype: 'application/json'});
  bodyFail.push({name: 'ct-form', as, raw: new URLSearchParams(Object.entries(valid).map(([k, v]) => [k, String(v)])).toString() || 'a=b', ctype: 'application/x-www-form-urlencoded'});
  bodyFail.push({name: 'ct-text', as, raw: JSON.stringify(valid), ctype: 'text/plain'});
  bodyFail.push({name: 'ct-none', as, raw: JSON.stringify(valid), ctype: ''});
  maySucceed.push({name: 'ct-json-charset-weird', as, raw: JSON.stringify(valid), ctype: 'application/json; charset=utf-16'});
  mustFail.push({name: 'body-70KB', as, raw: JSON.stringify({...valid, pad: 'x'.repeat(70_000)}), ctype: 'application/json'});
  mustFail.push({name: 'body-70KB-no-length', as, raw: () => new Blob([JSON.stringify({...valid, pad: 'y'.repeat(70_000)})]).stream(), ctype: 'application/json', headers: {}});
  if (GLOBAL.has(key)) {
    for (const k of Object.keys(valid)) for (const [wn, wv] of Object.entries(WRONG)) mustFail.push({name: `wrong:${k}=${wn}`, as, body: {...valid, [k]: wv}});
    return {mustFail, maySucceed: []};
  }
  maySucceed.push({name: 'valid', as, body: valid});
  maySucceed.push({name: 'extras', as, body: {...valid, id: 999999, workspaceId: f.B.ws, boardId: f.B.board, userId: f.userB, ownerId: f.userB, createdBy: f.userB, role: 'owner', plan: 'team', isAdmin: true, constructor: {prototype: {polluted: 1}}, ['__proto__']: {polluted: 1}}});
  const keys = Object.keys(valid).length ? Object.keys(valid) : ['name', 'title', 'body', 'text'];
  for (const k of keys) {
    maySucceed.push({name: `missing:${k}`, as, body: Object.fromEntries(Object.entries(valid).filter(([x]) => x !== k))});
    for (const [wn, wv] of Object.entries(WRONG)) maySucceed.push({name: `wrong:${k}=${wn}`, as, body: {...valid, [k]: wv}});
    if (typeof valid[k] === 'string' || !(k in valid)) {
      for (const [pn, pv] of Object.entries(POISON)) maySucceed.push({name: `poison:${k}=${pn}`, as, body: {...valid, [k]: pv}});
    }
    if (Array.isArray(valid[k])) {
      maySucceed.push({name: `arr:${k}=1000`, as, body: {...valid, [k]: Array.from({length: 1000}, (_, i) => valid[k][0] ?? i + 1)}});
      maySucceed.push({name: `arr:${k}=nested-poison`, as, body: {...valid, [k]: [POISON.nul, -1, null, {}]}});
    }
  }
  return {mustFail, maySucceed};
}

const destructive = [];
let n = 0;
const t0 = Date.now();
for (const route of routes) {
  const key = `${route.method} ${route.path}`;
  if (DESTRUCTIVE.has(key) || route.method === 'DELETE') {
    destructive.push(route);
    continue;
  }
  if (destructiveOnly) continue;
  await keepAlive();
  await runRoute(route, true);
  if (++n % 10 === 0) console.error(`${n}/${routes.length} routes, ${Math.round((Date.now() - t0) / 1000)} s`);
}
// Destructive last; after each, re-sign-in Z (auth routes can end its session).
for (const route of destructive) {
  await keepAlive();
  await runRoute(route, false);
  users.Z = await new Client('Z').signIn('api-z@audit.example.com').catch(() => users.Z);
}

async function runRoute(route, check) {
  const {mustFail, maySucceed} = probesFor(route);
  const before = check ? await fp() : null;
  const rows = [];
  await pool(mustFail, p => send(route, p), conc(route));
  if (check) {
    await sleep(300);
    const after = await fp();
    const changed = diffPrints(before, after);
    if (changed.length) {
      // Find the culprit one by one.
      const culprits = [];
      for (const p of mustFail) {
        const b = await fp();
        const {row} = await send(route, p);
        await sleep(200);
        const a = await fp();
        const d = diffPrints(b, a);
        if (d.length) culprits.push({probe: p.name, status: row.status, tables: d});
      }
      sideEffects.push({route: `${route.method} ${route.path}`, changed, culprits});
      fs.writeFileSync(path.join(OUT, only ? `side-effects-${only.replace(/\W+/g, '_')}.json` : 'side-effects.json'), JSON.stringify(sideEffects, null, 1));
    }
  }
  await pool(maySucceed, p => send(route, p), conc(route));
}

function conc(route) {
  return THROTTLE[`${route.method} ${route.path}`] ? 1 : 10;
}
async function pool(items, fn, n) {
  let i = 0;
  await Promise.all(Array.from({length: n}, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

await pg.end();
fs.writeFileSync(path.join(OUT, only ? `side-effects-${only.replace(/\W+/g, '_')}.json` : 'side-effects.json'), JSON.stringify(sideEffects, null, 1));
console.error(`done in ${Math.round((Date.now() - t0) / 1000)} s`);
