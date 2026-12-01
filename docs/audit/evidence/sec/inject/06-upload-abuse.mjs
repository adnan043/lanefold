// SEC (inject slice): upload abuse on the ATTACK server (local dev-files stand-in): blocked types, size lie, HTML bytes under an
// image type, hostile names, and the headers /attachments/:id/view leads to. Run after 01.
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const B = process.env.AUDIT_BASE;
const fx = JSON.parse(fs.readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const a = await new Client().signIn('sec3-alice@audit.example.com');
const log = (k, r) => console.log(k.padEnd(40), r.status, (r.text || '').slice(0, 140).replace(/\n/g, ' '));
for (const ct of ['image/svg+xml', 'text/html', 'application/xhtml+xml', 'text/javascript', 'application/octet-stream', 'IMAGE/SVG+XML', 'image/png; charset=x', 'text/html;']) {
  log(`card upload ${ct}`, await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'x', contentType: ct, size: 10}));
  log(`chat upload ${ct}`, await a.req('POST', `/conversations/${fx.conv}/attachments`, {name: 'x', contentType: ct, size: 10}));
}
log('card upload size 0', await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'x', contentType: 'image/png', size: 0}));
log('card upload size -1', await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'x', contentType: 'image/png', size: -1}));
log('card upload size 1e15', await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'x', contentType: 'image/png', size: 1e15}));
log('card upload size 1.5', await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'x', contentType: 'image/png', size: 1.5}));
// declared 5 bytes, send 5000 (size lie) -> stand-in refuses; platform behaviour not testable locally
let r = await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'lie.png', contentType: 'image/png', size: 5});
let put = await fetch(B + r.json.upload.url, {method: 'PUT', headers: r.json.upload.headers, body: 'x'.repeat(5000)}); console.log('size-lie PUT (dev stand-in)', put.status);
// HTML bytes declared as image/png, hostile name with CRLF/quotes
const html = '<html><script>alert(document.domain)</script></html>';
r = await a.req('POST', `/cards/${fx.card}/attachments/upload`, {name: 'a"b\r\nSet-Cookie: x=1;.png', contentType: 'image/png', size: html.length}); log('upload html-as-png w/ CRLF name', r);
put = await fetch(B + r.json.upload.url, {method: 'PUT', headers: r.json.upload.headers, body: html}); console.log('PUT', put.status);
const id = r.json.attachmentId; log('complete', await a.req('POST', `/attachments/${id}/complete`));
const det = await a.req('GET', `/cards/${fx.card}/detail`); const att = (det.json?.attachments || det.json?.card?.attachments || []).find(x => x.id === id); console.log('stored name:', JSON.stringify(att?.name));
r = await a.req('GET', `/attachments/${id}/view`); console.log('view', r.status, r.headers.get('location'), r.headers.get('cache-control'));
const f = await fetch(B + r.headers.get('location'), {headers: {Cookie: a.cookieHeader()}});
console.log('file headers: type=', f.headers.get('content-type'), '| disp=', f.headers.get('content-disposition'), '| nosniff=', f.headers.get('x-content-type-options'), '| set-cookie=', f.headers.get('set-cookie'));
// another user (not in the workspace) reading the file id via dev-files directly: the id is the capability
const evil = await fetch(B + r.headers.get('location')); console.log('dev-files GET without cookies:', evil.status);
