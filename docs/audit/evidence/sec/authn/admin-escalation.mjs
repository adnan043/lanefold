// /site-api/admin/* and other site-permission routes as (1) a plain user, (2) a limited delegate (site:user:read/update +
// site:role:read/update, set up via SQL), (3) the template's `admin` role. Expect 403 and no escalation past what you hold.
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
import {sql} from './lib.mjs';
const id = e => Number(sql(`SELECT id FROM users WHERE email='${e}'`));
const [A, D, ADM, E] = ['sec2-a', 'sec2-d', 'sec2-admin', 'sec2-e'].map(n => id(`${n}@audit.example.com`));
sql(`INSERT INTO roles (slug, name, is_system, updated_at) VALUES ('sec2-limited', 'Sec2 limited', false, now()) ON CONFLICT (slug) DO NOTHING`);
sql(`INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.slug='sec2-limited' AND p.codename IN ('site:user:read','site:user:update','site:role:read','site:role:update') ON CONFLICT DO NOTHING`);
sql(`INSERT INTO user_roles (user_id, role_id) SELECT ${D}, id FROM roles WHERE slug='sec2-limited' ON CONFLICT DO NOTHING`);
const show = (who, label, r) => console.log(who.padEnd(8), label.padEnd(58), r.status, (r.json?.error ?? '') + ' ' + (r.json?.message ?? '').slice(0, 70));
const user = await new Client().signIn('sec2-a@audit.example.com');
for (const [m, p, b] of [['GET', '/admin/users'], ['GET', `/admin/users/${E}`], ['PATCH', `/admin/users/${E}`, {status: 'suspended'}], ['PUT', `/admin/users/${A}/roles`, {roles: ['admin']}],
  ['POST', `/admin/users/${E}/sessions/revoke`], ['POST', `/admin/users/${E}/two-factor/disable`], ['GET', '/admin/roles'], ['GET', '/admin/permissions'], ['POST', '/admin/roles', {slug: 'sec2-x', name: 'x', permissions: ['*']}],
  ['PATCH', '/admin/roles/member', {permissions: ['*']}], ['DELETE', '/admin/roles/member'], ['GET', '/admin/audit'], ['GET', '/user-search?q=a'], ['GET', '/billing/settings'], ['PUT', '/billing/settings', {billingMode: 'FREE_FOR_ALL'}],
  ['GET', '/billing/plans'], ['PATCH', '/billing/plans/pro', {maxMembers: 999}], ['GET', '/billing/workspaces']])
  show('user', `${m} ${p}`, await user.req(m, p, b));
const lim = await new Client().signIn('sec2-d@audit.example.com');
for (const [m, p, b] of [['PUT', `/admin/users/${D}/roles`, {roles: ['sec2-limited', 'admin']}], ['PUT', `/admin/users/${D}/roles`, {roles: ['sec2-limited', 'owner']}],
  ['PATCH', '/admin/roles/sec2-limited', {permissions: ['site:user:read', 'site:user:update', 'site:role:read', 'site:role:update', 'site:billing:manage']}],
  ['PATCH', '/admin/roles/sec2-limited', {permissions: ['site:user:read', 'site:user:update', 'site:role:read', 'site:role:update', 'site:role:*']}],
  ['POST', '/admin/roles', {slug: 'sec2-wild', name: 'w', permissions: ['site:*']}], ['POST', '/admin/roles', {slug: 'sec2-star', name: 's', permissions: ['*']}],
  ['PATCH', '/admin/roles/admin', {permissions: ['*']}], ['PUT', `/admin/users/${ADM}/roles`, {roles: []}], ['PATCH', `/admin/users/${ADM}`, {status: 'suspended'}],
  ['POST', `/admin/users/${ADM}/sessions/revoke`], ['GET', '/admin/audit'], ['PUT', `/admin/users/${E}/roles`, {roles: ['sec2-limited']}], ['PUT', `/admin/users/${E}/roles`, {roles: []}]])
  show('limited', `${m} ${p} ${JSON.stringify(b ?? '').slice(0, 40)}`, await lim.req(m, p, b));
const adm = await new Client().signIn('sec2-admin@audit.example.com');
for (const [m, p, b] of [['PUT', `/admin/users/${ADM}/roles`, {roles: ['admin', 'owner']}], ['POST', '/admin/roles', {slug: 'sec2-y', name: 'y', permissions: ['site:user:read']}],
  ['PATCH', '/admin/roles/admin', {permissions: ['site:billing:manage']}], ['PUT', '/billing/settings', {billingMode: 'PAID'}], ['GET', '/user-search?q=sec2'], ['GET', '/admin/users?email=sec2-a@audit.example.com']]) {
  const r = await adm.req(m, p, b); show('admin', `${m} ${p}`, r);
  if (p.startsWith('/user-search') || p.startsWith('/admin/users?')) console.log('         emails shown:', JSON.stringify((r.json?.users ?? []).slice(0, 3).map(u => u.email)));
}
console.log('D roles after:', sql(`SELECT string_agg(r.slug, ',') FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=${D}`));
console.log('sec2-limited perms after:', sql(`SELECT string_agg(p.codename, ',') FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.slug='sec2-limited'`));
