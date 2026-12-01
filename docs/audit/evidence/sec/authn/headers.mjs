// Security headers + CSP (header or <meta>) on every page type of the attack server.
import {Client, BASE_URL} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const a = await new Client().signIn('sec2-a@audit.example.com');
const ws = await a.ok('POST', '/workspaces', {name: 'sec2 headers ws'});
const wsId = ws.id ?? ws.workspace?.id;
const b = await a.ok('POST', `/workspaces/${wsId}/boards`, {name: 'sec2 headers board'});
const boardId = b.id ?? b.board?.id;
const share = await a.req('POST', `/boards/${boardId}/share`, {});
const token = share.json?.token ?? (share.json?.url ?? '').split('/b/')[1]?.replace(/\/$/, '');
console.log('share', share.status, token ? '<token>' : JSON.stringify(share.json).slice(0, 200));
const want = ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy', 'x-frame-options', 'strict-transport-security', 'cache-control', 'x-robots-tag'];
const pages = ['/', '/pricing/', '/features/', '/blog/', '/about/', '/account/login/', '/app/', '/dashboard/', '/checkout/', '/thanks/', `/b/${token}/`, '/b/not-a-real-token/', '/no-such-page/', '/site-api/health', '/site-api/me', '/sitemap.xml', '/rss.xml', '/robots.txt'];
for (const p of pages) {
  for (const who of ['anon', 'user']) {
    const r = await fetch(BASE_URL + p, {headers: who === 'user' ? {Cookie: a.cookieHeader()} : {}, redirect: 'manual'});
    const body = await r.text();
    const meta = /<meta http-equiv="content-security-policy" content="([^"]*)"/i.exec(body)?.[1];
    const robotsMeta = /<meta name="robots" content="([^"]*)"/i.exec(body)?.[1];
    const h = Object.fromEntries(want.map(k => [k, r.headers.get(k)]));
    const missing = want.slice(1, 6).filter(k => !h[k]);
    console.log(`${p.replace(token, '<token>')} [${who}] ${r.status} missing=${missing.join(',') || '-'} csp=${h['content-security-policy'] ? 'header' : meta ? 'meta' : 'NONE'}${meta && /unsafe-inline|unsafe-eval/.test(meta) ? '(UNSAFE)' : ''} cache=${h['cache-control']} robots=${h['x-robots-tag'] ?? robotsMeta ?? '-'}`);
  }
}
