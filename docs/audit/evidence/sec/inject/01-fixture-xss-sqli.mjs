// SEC (inject slice): builds a workspace full of XSS / SQLi payloads on the ATTACK server and prints what the API stored.
// Run: AUDIT_BASE=http://localhost:4398 node 01-fixture-xss-sqli.mjs   (users sec3-alice/bob made with mkuser.mjs, AUDIT_DB=audit_attack)
// Writes ./fixture.json (ids + share url) for 02-render-check.mjs.
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const X = n => `<img src=x onerror=xss('${n}')>`.slice(0, 40); // <=40 chars: fits every name field
const XL = n => `<img src=x onerror="xss('${n}')"><script>xss('${n}s')</script><svg onload=xss('${n}v')>"'\`${n}`;
const log = (k, r) => console.log(k.padEnd(34), r.status, (r.text || '').slice(0, 160).replace(/\n/g, ' '));
const a = await new Client().signIn('sec3-alice@audit.example.com');
const out = {};
let r = await a.req('POST', '/workspaces', {name: X('ws')}); log('workspace (xss name)', r);
const ws = r.json?.workspace?.id ?? r.json?.id; out.ws = ws;
r = await a.req('POST', `/workspaces/${ws}/boards`, {name: X('board')}); log('board (xss name)', r);
const board = r.json?.board?.id ?? r.json?.id; out.board = board;
r = await a.req('POST', `/boards/${board}/lanes`, {name: X('lane')}); log('lane (xss name)', r);
const lane = r.json?.lane?.id ?? r.json?.id; out.lane = lane;
r = await a.req('POST', `/lanes/${lane}/cards`, {titles: [X('title'), "x' OR 1=1; DROP TABLE cards;--"]}); log('cards (xss/sqli title)', r);
const card = r.json?.items?.[0]?.id; out.card = card;
const md = `${XL('desc')}\n\n[click](javascript:window.__xss=1) [c2](JaVaScRiPt:alert(1)) [c3](data:text/html,<script>alert(1)</script>) [c4](https://ok.example/"onmouseover="alert(1)) <a href="javascript:alert(1)">raw</a> ![i](javascript:alert(1)) https://e.example/"><svg/onload=alert(1)>`;
r = await a.req('PATCH', `/cards/${card}/details`, {descriptionMd: md}); log('description (md xss)', r);
r = await a.req('POST', `/cards/${card}/comments`, {body: md, mentions: []}); log('comment (md xss)', r);
r = await a.req('POST', `/boards/${board}/labels`, {name: X('label'), colorHex: '#ff0000', color: '#ff0000'}); log('label (xss name)', r);
const label = r.json?.label?.id; if (label) { r = await a.req('PUT', `/cards/${card}/labels/${label}`); log('apply label', r); }
for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'http://example.com', 'https://user:pw@example.com', 'https://example.com/"><script>alert(1)</script>', 'https://127.0.0.1/', 'https://169.254.169.254/latest/meta-data/']) {
  r = await a.req('POST', `/cards/${card}/attachments/link`, {url, name: X('link')}); log(`link ${url.slice(0, 30)}`, r);
}
r = await a.req('POST', `/boards/${board}/fields`, {name: X('field'), type: 'text'}); log('custom field (xss name)', r);
const field = r.json?.field?.id; if (field) { r = await a.req('PUT', `/cards/${card}/fields/${field}`, {value: X('fieldval')}); log('field value', r); }
r = await a.req('POST', `/boards/${board}/fields`, {name: 'dd', type: 'dropdown', options: [{name: X('opt'), color: '#00ff00'}]}); log('dropdown option xss', r);
// chat
r = await a.req('GET', `/boards/${board}/conversation`); log('board conversation', r);
let conv = r.json?.conversation?.id ?? r.json?.id;
if (!conv) { r = await a.req('POST', `/boards/${board}/conversation`); log('create board conv', r); conv = r.json?.conversation?.id ?? r.json?.id; }
out.conv = conv;
r = await a.req('POST', `/conversations/${conv}/messages`, {body: md, clientId: 'c' + Date.now(), mentions: [], cardIds: [], attachmentIds: []}); log('chat message (md xss)', r);
// file attachment with hostile name
r = await a.req('POST', `/cards/${card}/attachments/upload`, {name: `../../${X('file')}.png`, contentType: 'image/png', size: 4}); log('upload hostile name', r);
if (r.json?.upload) { const p = await fetch(new URL(r.json.upload.url, 'http://localhost:4398'), {method: 'PUT', headers: r.json.upload.headers, body: '<h1>'}); console.log('PUT', p.status); r = await a.req('POST', `/attachments/${r.json.attachmentId}/complete`); log('complete', r); }
// SQLi probes on search-ish routes
for (const q of ["' OR '1'='1", "%", "_", "\\", "'; SELECT pg_sleep(5);--", "%' UNION SELECT email FROM users--"]) {
  const t = Date.now(); r = await a.req('GET', `/workspaces/${ws}/search?q=${encodeURIComponent(q)}`); log(`search ${q.slice(0, 20)} ${Date.now() - t}ms`, r);
}
r = await a.req('GET', `/workspaces/${ws}/members/search?q=${encodeURIComponent("%")}`); log('members/search %', r);
r = await a.req('GET', `/cards/refs?ids=${encodeURIComponent("1,2) OR (1=1")}`); log('cards/refs sqli', r);
r = await a.req('GET', `/boards/${board}/people?q=${encodeURIComponent("' OR 1=1--")}`); log('board people sqli', r);
r = await a.req('GET', `/notifications?workspaceId=${encodeURIComponent('1 OR 1=1')}&before=${encodeURIComponent('1;--')}`); log('notifications sqli', r);
r = await a.req('GET', `/workspaces/${ws}/audit?before=${encodeURIComponent("1 OR 1=1")}`); log('audit before sqli', r);
r = await a.req('POST', `/boards/${board}/saved-filters`, {name: X('f'), filter: {q: "' OR 1=1--"}}); log('saved filter', r);
r = await a.req('POST', `/boards/${board}/share`, {}); log('share', r); out.share = r.json?.url;
fs.writeFileSync(new URL('./fixture.json', import.meta.url), JSON.stringify(out, null, 1));
console.log(out);
