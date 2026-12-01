// Calls every read a plain workspace MEMBER (and a workspace ADMIN, and an anonymous visitor on the public link) can
// make, and reports any email address in the answer that is not the caller's own. node email-leak-scan.mjs <run>
import fs from 'node:fs';
const {Client} = await import('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs');
const run = process.argv[2]; const ids = JSON.parse(fs.readFileSync(`./erasure-ids-${run}.json`, 'utf8'));
const MEM = `priv-mem-${run}@audit.example.com`;
const o = await new Client().signIn(ids.OWNER); const m = await new Client().signIn(MEM);
const mid = (await m.req('GET', '/auth/me')).json; const memId = mid.user?.id ?? mid.id;
const inv = (await o.req('POST', `/workspaces/${ids.W}/invites`, {role: 'member', email: MEM})).json;
console.log('accept', (await m.req('POST', '/invites/accept', {token: inv.token})).status);
await o.req('POST', `/cards/${ids.C}/comments`, {body: 'hi member', mentions: [memId]});
const dm = (await o.req('POST', `/workspaces/${ids.W}/conversations`, {kind: 'dm', userIds: [memId]})).json;
const share = (await o.req('POST', `/boards/${ids.B}/share`, {})).json;
const shareToken = share?.token ?? share?.link?.split('/').filter(Boolean).pop();
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const paths = [
  '/auth/me', '/me', '/workspaces', `/workspaces/${ids.W}/members`, `/workspaces/${ids.W}/members/search?q=priv`, `/workspaces/${ids.W}/chat-people`,
  `/workspaces/${ids.W}/conversations`, `/conversations/${dm?.id}/members`, `/boards/${ids.B}`, `/boards/${ids.B}/members`, `/boards/${ids.B}/members/candidates?q=priv`,
  `/boards/${ids.B}/people`, `/cards/${ids.C}/detail`, `/cards/${ids.C}/people`, `/cards/${ids.C}/comments`, `/cards/${ids.C}/activity`,
  `/workspaces/${ids.W}/search?q=priv`, '/my-day', '/notifications', `/workspaces/${ids.W}/invites`, `/workspaces/${ids.W}/join-links`, `/boards/${ids.B}/invites`,
  `/boards/${ids.B}/export.json`, `/boards/${ids.B}/export.csv`, `/workspaces/${ids.W}/audit`, `/boards/${ids.B}/workload`, `/boards/${ids.PB}/access-requests`,
  `/workspaces/${ids.W}/billing`, '/billing/mine', '/guest-boards', '/preferences', '/notification-email', '/morning-digest', '/account/delete-preflight', '/user-search?q=priv', '/admin/users',
];
for (const [who, c, own] of [['member', m, MEM], ['owner(ws)', o, ids.OWNER]]) {
  for (const p of paths) {
    const r = await c.req('GET', p);
    const found = [...new Set((r.text.match(EMAIL) || []).filter(e => e.toLowerCase() !== own.toLowerCase()))];
    const masked = (r.text.match(/maskedEmail/g) || []).length;
    console.log(`${who.padEnd(9)} ${String(r.status).padEnd(3)} ${p.padEnd(55)} otherEmails=${found.length ? found.join(' ') : '-'}${masked ? ' masked=' + masked : ''}`);
  }
}
const anon = new Client();
for (const p of [`/public/boards/${shareToken}`, `/b/${shareToken}/`]) {
  const r = await anon.req('GET', p);
  console.log(`anon      ${r.status} ${p}  emails=${(r.text.match(EMAIL) || []).join(' ') || '-'}  ownerNameShown=${r.text.includes('Priv owner')}`);
}
