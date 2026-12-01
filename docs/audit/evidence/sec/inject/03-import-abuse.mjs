// SEC (inject slice): Trello-import parsing abuse on the ATTACK server: __proto__/constructor lane+label keys, deep-nested
// JSON bodies, oversized bodies, unknown fields. Run: AUDIT_BASE=http://localhost:4398 node 03-import-abuse.mjs (after 01).
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const fx = JSON.parse(fs.readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const a = await new Client().signIn('sec3-alice@audit.example.com');
const log = (k, r) => console.log(k.padEnd(36), r.status, (r.text || '').slice(0, 200).replace(/\n/g, ' '));
const importId = 'audit-' + Date.now();
let r = await a.req('POST', `/workspaces/${fx.ws}/import/trello/start`, {
  importId, name: 'proto-import', totalCards: 3,
  lanes: [{ext: '__proto__', name: 'P'}, {ext: 'constructor', name: 'C'}, {ext: 'hasOwnProperty', name: 'H'}],
  labels: [{ext: '__proto__', name: 'L', color: '#FF0000'}],
});
log('start __proto__ lanes', r);
const board = r.json?.board?.id;
const card = (ext, lane, extra = {}) => ({ext, lane, title: 'T ' + ext, desc: '', due: null, done: false, labels: ['__proto__'], checklists: [], comments: [{by: '<b>x</b>', at: '', text: 'c'}], links: [{name: 'j', url: 'https://example.com'}], ...extra});
r = await a.req('POST', `/boards/${board}/import/trello/cards`, {importId, cards: [card('c1', '__proto__'), card('c2', 'constructor'), card('c3', 'toString')]});
log('chunk lane toString (unknown)', r);
r = await a.req('POST', `/boards/${board}/import/trello/cards`, {importId, cards: [card('c1', '__proto__'), card('c2', 'constructor')]});
log('chunk __proto__/constructor', r);
r = await a.req('POST', `/boards/${board}/import/trello/cards`, {importId, cards: [card('c9', '__proto__', {links: [{name: 'j', url: 'javascript:alert(1)'}]})]});
log('chunk javascript: link', r);
r = await a.req('POST', `/boards/${board}/import/trello/cards`, {importId, cards: [card('c8', 'constructor', {__proto__: {isAdmin: true}, workspaceId: 1, boardId: 1})]});
log('chunk extra keys / __proto__ obj', r);
// deep nesting inside 64 KB
const deep = '{"importId":"' + importId + '","cards":' + '['.repeat(30000) + ']'.repeat(30000) + '}';
let t = Date.now(); r = await a.req('POST', `/boards/${board}/import/trello/cards`, undefined, {raw: deep, headers: {'Content-Type': 'application/json'}});
log(`deep nesting 30k (${Date.now() - t}ms)`, r);
r = await a.req('POST', `/boards/${board}/import/trello/cards`, undefined, {raw: 'x'.repeat(70 * 1024), headers: {'Content-Type': 'application/json'}});
log('70 KB body', r);
// same 70KB but chunked/no content-length
{ const res = await fetch(`${process.env.AUDIT_BASE}/site-api/boards/${board}/import/trello/cards`, {method: 'POST', duplex: 'half', headers: {Origin: process.env.AUDIT_BASE, Cookie: a.cookieHeader(), 'x-csrf-token': a.jar.get('site_csrf'), 'Content-Type': 'application/json'}, body: new Blob(['{"a":"' + 'x'.repeat(200 * 1024) + '"}']).stream()});
  log('200 KB streamed body (no length)', {status: res.status, text: await res.text()}); }
r = await a.req('GET', `/boards/${board}`); log('imported board read', r);
r = await a.req('GET', `/boards/${board}/export.csv`); log('export csv', r);
console.log(r.text.slice(0, 600));
