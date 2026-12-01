// SEC (inject slice): public share link lifecycle on the ATTACK server: hashed storage, rotate, revoke, headers, head leaks,
// what the JSON exposes. Run after 01: AUDIT_BASE=http://localhost:4398 node 05-share-token.mjs
import fs from 'node:fs';
import {execSync} from 'node:child_process';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const B = process.env.AUDIT_BASE;
const fx = JSON.parse(fs.readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const a = await new Client().signIn('sec3-alice@audit.example.com');
const tok = u => u.match(/\/b\/([^/]+)\//)[1];
const ip = {'cf-connecting-ip': '10.9.' + Math.floor(Math.random() * 250) + '.7'};
const get = async (t, path = 'page') => { const r = await fetch(path === 'page' ? `${B}/b/${t}/` : `${B}/site-api/public/boards/${t}`, {headers: ip}); return {status: r.status, h: r.headers, text: await r.text()}; };
let r = await a.req('POST', `/boards/${fx.board}/share`, {}); const t1 = tok(r.json.url); console.log('share (rotate)', r.status, 'token length', t1.length);
const row = execSync(`docker exec lanefold-pg psql -U postgres -d audit_attack -Atc "select length(share_token_hash), share_token_hash = encode(sha256('${t1}'::bytea),'hex') from boards where id=${fx.board}"`).toString().trim();
console.log('DB: hash length | equals sha256(token):', row, '| raw token stored anywhere in boards row:', execSync(`docker exec lanefold-pg psql -U postgres -d audit_attack -Atc "select count(*) from boards where row_to_json(boards)::text like '%${t1}%'"`).toString().trim());
let p = await get(t1); console.log('page', p.status, 'X-Robots-Tag:', p.h.get('x-robots-tag'), '| Referrer-Policy:', p.h.get('referrer-policy'), '| cache:', p.h.get('cache-control'), '| CSP present:', !!p.h.get('content-security-policy'));
console.log('  meta robots:', (p.text.match(/<meta name="robots"[^>]*>/) || ['none'])[0], '| token in <head> links/meta:', /<(link|meta)[^>]*${t1}/.test(p.text) || new RegExp(`<(link|meta)[^>]*${t1}`).test(p.text));
let j = await get(t1, 'api'); console.log('api', j.status, 'X-Robots-Tag:', j.h.get('x-robots-tag'));
console.log('  contains "@":', /@/.test(j.text), '| keys:', Object.keys(JSON.parse(j.text).board || {}).join(','), '| card keys:', Object.keys(JSON.parse(j.text).board.lanes[0].cards[0] || {}).join(','));
r = await a.req('POST', `/boards/${fx.board}/share`, {}); const t2 = tok(r.json.url); console.log('rotate', r.status);
console.log('old token after rotate:', (await get(t1, 'api')).status, '| new:', (await get(t2, 'api')).status);
r = await a.req('DELETE', `/boards/${fx.board}/share`); console.log('revoke', r.status);
console.log('new token after revoke:', (await get(t2, 'api')).status, (await get(t2)).status);
// timing: valid-format unknown token vs malformed
const time = async t => { const s = performance.now(); await get(t, 'api'); return performance.now() - s; };
let un = 0, mal = 0; for (let i = 0; i < 5; i++) { un += await time('A'.repeat(43)); mal += await time('short'); }
console.log('avg ms unknown-43:', (un / 5).toFixed(1), 'malformed:', (mal / 5).toFixed(1));
// re-share for later checks
r = await a.req('POST', `/boards/${fx.board}/share`, {}); fx.share = r.json.url; fs.writeFileSync(new URL('./fixture.json', import.meta.url), JSON.stringify(fx, null, 1));
