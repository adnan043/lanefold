// `next` after sign-in (open redirect), /auth/owner, /auth/demo-login, /site-api/dev-files, /portal/* redirect.
import {Client, BASE_URL, PASSWORD} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const nexts = ['//evil.com', '/\\evil.com', '%2F%2Fevil.com', '/%2F%2Fevil.com', '/%5Cevil.com', 'javascript:alert(1)', '/\t/evil.com', 'https://evil.com', '/app/../..//evil.com', '/∕∕evil.com', '/ /evil.com', '/app/boards/1'];
for (const [who, label] of [['sec2-a@audit.example.com', 'user'], ['sec2-admin@audit.example.com', 'site admin']]) {
  for (const n of nexts) {
    const c = new Client(); await c.req('GET', '/auth/csrf');
    const r = await c.req('POST', '/auth/login', {email: who, password: PASSWORD, next: n}, {headers: {'cf-connecting-ip': '10.84.0.' + Math.floor(Math.random() * 250)}});
    console.log(label.padEnd(10), JSON.stringify(n).padEnd(26), '→', r.status, JSON.stringify(r.json?.next));
  }
}
const g = async (p, o = {}) => { const r = await fetch(BASE_URL + p, {redirect: 'manual', ...o}); return `${r.status} ${r.headers.get('location') ?? ''} ${(await r.text()).slice(0, 100)}`; };
console.log('GET /auth/demo-login', await g('/site-api/auth/demo-login'));
console.log('GET /auth/owner?ticket=<fake43>&next=//evil.com', await g('/site-api/auth/owner?ticket=' + 'A'.repeat(43) + '&next=//evil.com'));
const c = new Client(); await c.req('GET', '/auth/csrf');
const r = await c.req('POST', '/auth/owner', {ticket: 'A'.repeat(43), next: '//evil.com'}); console.log('POST /auth/owner fake ticket', r.status, r.text.slice(0, 120));
console.log('GET /site-api/dev-files/<guess>', await g('/site-api/dev-files/file_aaaaaaaaaaaaaaaaaaaaaaaaaa'));
console.log('PUT /site-api/dev-files/<guess> cross-site', await g('/site-api/dev-files/file_aaaaaaaaaaaaaaaaaaaaaaaaaa', {method: 'PUT', body: 'x', headers: {origin: 'https://evil.com'}}));
for (const p of ['/portal//evil.com', '/portal/%2F%2Fevil.com', '/portal\\evil.com', '/portal/..//evil.com', '/portal/?next=//evil.com'])
  console.log('GET', p, await g(p));
