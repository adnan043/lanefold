// Workspace state machine: create (limit 10 own), rename, transfer, archive (typed name)/restore, leave/demote last owner,
// raise own role, grant above own role, the create cap after restore/transfer.
import {user, expect, brief, done, sql} from './lib.mjs';
const o = await user('ws-owner'), a = await user('ws-admin'), m = await user('ws-member'), v = await user('ws-viewer'), x = await user('ws-outsider');

let r = await o.req('POST', '/workspaces', {name: 'Req WS'});
expect('owner creates a workspace (201)', r.status === 201, brief(r));
const ws = r.json.workspace.id;
// seat others with a join link per role
async function join(c, role) {
  const l = await o.req('POST', `/workspaces/${ws}/join-links`, {role, expiresInDays: 1, maxUses: 1});
  return c.req('POST', '/invites/accept', {token: l.json.token});
}
for (const [c, role] of [[a, 'admin'], [m, 'member'], [v, 'viewer']]) { r = await join(c, role); expect(`${c.name} joins as ${role}`, r.status === 201 && r.json.role === role, brief(r)); }

// rename
r = await m.req('PATCH', `/workspaces/${ws}`, {name: 'Renamed by member'}); expect('member cannot rename (403)', r.status === 403, brief(r));
r = await a.req('PATCH', `/workspaces/${ws}`, {name: 'Renamed by admin'}); expect('admin can rename', r.status === 200, brief(r));
r = await x.req('PATCH', `/workspaces/${ws}`, {name: 'x'}); expect('outsider rename -> 404', r.status === 404, brief(r));

// raise own role / grant above own
r = await m.req('PATCH', `/workspaces/${ws}/members/${m.id}`, {role: 'admin'}); expect('member raises own role -> refused', r.status === 403 || r.status === 409, brief(r));
r = await a.req('PATCH', `/workspaces/${ws}/members/${a.id}`, {role: 'viewer'}); expect('admin lowers own role (SPEC §7 says allowed)', r.status === 200, brief(r));
r = await a.req('PATCH', `/workspaces/${ws}/members/${m.id}`, {role: 'owner'}); expect('admin grants owner -> refused', r.status >= 400 && r.status < 500, brief(r));
r = await a.req('POST', `/workspaces/${ws}/join-links`, {role: 'owner'}); expect('admin join link with role owner -> 422', r.status === 422, brief(r));
r = await m.req('POST', `/workspaces/${ws}/join-links`, {role: 'member'}); expect('member creates join link -> 403', r.status === 403, brief(r));
r = await a.req('PATCH', `/workspaces/${ws}/members/${o.id}`, {role: 'member'}); expect('admin demotes owner -> 403', r.status === 403, brief(r));
r = await a.req('DELETE', `/workspaces/${ws}/members/${o.id}`); expect('admin removes owner -> 403', r.status === 403, brief(r));

// last owner
r = await o.req('POST', `/workspaces/${ws}/leave`); expect('last owner cannot leave (409 last_owner)', r.status === 409 && r.json?.error === 'last_owner', brief(r));
r = await o.req('PATCH', `/workspaces/${ws}/members/${o.id}`, {role: 'admin'}); expect('last owner cannot demote self (409)', r.status === 409, brief(r));
expect('owner still a member after refused leave', sql(`select role from workspace_members where workspace_id=${ws} and user_id=${o.id}`) === 'owner', sql(`select role from workspace_members where workspace_id=${ws} and user_id=${o.id}`));

// transfer
r = await a.req('POST', `/workspaces/${ws}/transfer`, {userId: a.id}); expect('admin cannot transfer (403)', r.status === 403, brief(r));
r = await o.req('POST', `/workspaces/${ws}/transfer`, {userId: x.id}); expect('transfer to non-member -> 404', r.status === 404, brief(r));
r = await o.req('POST', `/workspaces/${ws}/transfer`, {userId: v.id}); expect('transfer to a viewer works (new owner)', r.status === 200, brief(r));
expect('old owner is admin, viewer is owner', sql(`select string_agg(user_id||':'||role, ',' order by user_id) from workspace_members where workspace_id=${ws} and user_id in (${o.id},${v.id})`) === `${o.id}:admin,${v.id}:owner`, sql(`select string_agg(user_id||':'||role, ',' order by user_id) from workspace_members where workspace_id=${ws} and user_id in (${o.id},${v.id})`));
r = await v.req('POST', `/workspaces/${ws}/leave`); expect('new owner (only owner) cannot leave', r.status === 409, brief(r));
r = await v.req('POST', `/workspaces/${ws}/transfer`, {userId: o.id}); expect('transfer back', r.status === 200, brief(r));

// archive / restore
r = await a.req('POST', `/workspaces/${ws}/archive`, {confirmName: 'Renamed by admin'}); expect('admin cannot archive (403)', r.status === 403, brief(r));
r = await o.req('POST', `/workspaces/${ws}/archive`, {confirmName: 'wrong'}); expect('archive with wrong typed name -> 422', r.status === 422, brief(r));
r = await o.req('POST', `/workspaces/${ws}/archive`, {confirmName: 'Renamed by admin'}); expect('owner archives with typed name', r.status === 200, brief(r));
r = await m.req('GET', `/workspaces/${ws}/boards`); expect('member: archived workspace boards -> 404', r.status === 404, brief(r));
r = await a.req('POST', `/workspaces/${ws}/restore`); expect('admin cannot restore -> 404', r.status === 404, brief(r));
r = await o.req('POST', `/workspaces/${ws}/restore`); expect('owner restores', r.status === 200, brief(r));
r = await m.req('GET', `/workspaces/${ws}/boards`); expect('member sees it again after restore', r.status === 200, brief(r));

// create cap: 10 own live workspaces; archive one, make a 10th again, restore -> 11 live?
const c2 = await user('ws-cap');
const ids = [];
for (let i = 0; i < 10; i++) { r = await c2.req('POST', '/workspaces', {name: `Cap ${i}`}); ids.push(r.json?.workspace?.id); }
r = await c2.req('POST', '/workspaces', {name: 'Cap 11'}); expect('11th workspace refused (409 limit_reached)', r.status === 409, brief(r));
await c2.req('POST', `/workspaces/${ids[0]}/archive`, {confirmName: 'Cap 0'});
r = await c2.req('POST', '/workspaces', {name: 'Cap 10b'}); expect('after archiving one, a new one is allowed', r.status === 201, brief(r));
r = await c2.req('POST', `/workspaces/${ids[0]}/restore`);
const live = sql(`select count(*) from workspaces where created_by=${c2.id} and archived_at is null`);
expect('restore keeps the 10-own-workspace cap (should refuse or keep <=10)', r.status !== 200 || Number(live) <= 10, `restore ${r.status}; live owned now ${live}`);
// transfer: creator gives a workspace away but createdBy still counts against them; the new owner owns it uncounted
r = await c2.req('POST', `/workspaces/${ids[1]}/join-links`, {role: 'member'});
const t = await user('ws-cap-heir'); await t.req('POST', '/invites/accept', {token: r.json.token});
await c2.req('POST', `/workspaces/${ids[1]}/transfer`, {userId: t.id});
await c2.req('POST', `/workspaces/${ids[1]}/leave`);
r = await c2.req('POST', '/workspaces', {name: 'after giving one away'});
expect('creator who gave a workspace away and left can create another (cap counts OWNED workspaces)', r.status === 201, brief(r));
done();
