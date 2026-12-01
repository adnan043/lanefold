// Measures status + Cache-Control (+ robots/referrer) of every page on the functional audit server, signed out and signed in.
// Run: node docs/audit/evidence/system-map/page-headers.mjs  (needs users map-hdr@ and map-hdradmin@audit.example.com from mkuser.mjs)
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client, BASE_URL} = await import(`${S}/tools/client.mjs`);

const user = await new Client().signIn('map-hdr@audit.example.com');
const admin = await new Client().signIn('map-hdradmin@audit.example.com');
// A public board link to measure /b/<token>/ (board:share is a site permission; the plain mkuser user lacks it).
const ws = await admin.ok('POST', '/workspaces', {name: 'Map headers'});
const board = await admin.ok('POST', `/workspaces/${ws.workspace.id}/boards`, {name: 'Shared', visibility: 'workspace'});
const share = await admin.ok('POST', `/boards/${board.board.id}/share`, {expiresInDays: 7});
const token = new URL(share.url, BASE_URL).pathname.split('/')[2];

const pages = ['/', '/about/', '/features/', '/pricing/', '/blog/', '/blog/__first__', '/account/login/', '/account/register/',
  '/account/forgot/', '/account/reset/', '/account/verify/', '/account/confirm-email/', '/account/cancel-email/',
  '/app/', '/app/b/1', '/dashboard/', '/dashboard/users', '/portal/users', `/b/${token}/`, '/b/not-a-real-token/',
  '/checkout/?id=pcs_abcdefgh12', '/thanks/?checkout=pcs_abcdefgh12', '/sitemap.xml', '/robots.txt', '/rss.xml', '/no-such-page/',
  '/site-api/me', '/site-api/billing/public-plans', '/site-api/health'];
// Pick a real blog slug.
const rss = await (await fetch(`${BASE_URL}/rss.xml`)).text();
const slug = (rss.match(/\/blog\/([^/<]+)\//) || [])[1] || 'missing';

async function head(path, client) {
  const res = await fetch(BASE_URL + path, {headers: client ? {Cookie: client.cookieHeader()} : {}, redirect: 'manual'});
  await res.arrayBuffer();
  const h = k => res.headers.get(k) ?? '—';
  return `${res.status} cc=${h('cache-control')} loc=${h('location')} robots=${h('x-robots-tag')}`;
}
console.log('| Path | Signed out | Signed in (user) | Signed in (site admin) |\n|---|---|---|---|');
for (const p0 of pages) {
  const p = p0.replace('__first__', `${slug}/`);
  const [a, b, c] = [await head(p), await head(p, user), await head(p, admin)];
  console.log(`| \`${p.replace(token, '<token>')}\` | ${a} | ${b} | ${c} |`);
}
