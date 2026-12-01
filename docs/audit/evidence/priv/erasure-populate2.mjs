// Step 1b: the card-dependent data (card id is in `items[0].id`). node erasure-populate2.mjs <run>
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(S + '/tools/client.mjs');
const run = process.argv[2];
const f = new URL(`./erasure-ids-${run}.json`, import.meta.url);
const ids = JSON.parse(fs.readFileSync(f, 'utf8'));
const o = await new Client().signIn(ids.OWNER), d = await new Client().signIn(ids.DEL);
const log = [];
async function x(c, m, p, b) { const r = await c.req(m, p, b); log.push(`${r.status} ${m} ${p}`); if (r.status >= 300) log.push('   ' + r.text.slice(0, 200)); return r.json ?? {}; }
const {delId, ownId, B, L} = ids;
const card = await x(d, 'POST', `/lanes/${L}/cards`, {title: 'Card by victim (note: my phone 555-0100)'}); const C = card.items?.[0]?.id;
await x(d, 'PUT', `/cards/${C}/members/${delId}`);
await x(d, 'PUT', `/cards/${C}/watch`);
const cm = await x(d, 'POST', `/cards/${C}/comments`, {body: 'Comment by victim mentioning owner', mentions: [ownId]});
const ocm = await x(o, 'POST', `/cards/${C}/comments`, {body: 'Owner mentions victim', mentions: [delId]});
const OCM = ocm.id ?? ocm.comment?.id ?? ocm.item?.id;
log.push('owner comment response keys: ' + Object.keys(ocm).join(','));
await x(d, 'PUT', `/comments/${OCM}/reactions`, {emoji: '👍'});
await x(d, 'POST', `/boards/${B}/saved-filters`, {name: 'My filter', filter: {text: 'phone'}, scope: 'private'});
await x(d, 'PUT', `/cards/${C}/recurrence`, {frequency: 'weekly', interval: 1, startOn: '2026-12-31'});
await x(d, 'POST', `/cards/${C}/save-template`, {name: 'Victim template'});
await x(d, 'POST', `/boards/${B}/flows`, {name: 'Victim flow', trigger: {kind: 'card_created'}, actions: [{type: 'notify', userId: delId}]});
await x(d, 'POST', `/cards/${C}/attachments/link`, {url: 'https://example.com/victim-doc', name: 'victim link'});
await x(d, 'POST', `/cards/${C}/attachments/upload`, {name: 'victim.pdf', size: 10, contentType: 'application/pdf'});
await x(d, 'PATCH', `/cards/${C}/details`, {dueOn: '2026-12-01'});
Object.assign(ids, {C, OCM});
fs.writeFileSync(f, JSON.stringify(ids, null, 1));
console.log(log.join('\n')); console.log(JSON.stringify(ids));
