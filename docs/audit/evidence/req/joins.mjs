// Join links and email-bound invites: expired, revoked, max uses, same person twice, member limit full, removed member,
// demoted maker, bound email mismatch, used twice, expired invite, accept after revoke.
import {user, expect, brief, done, sql} from './lib.mjs';
const o = await user('jn-owner'), a = await user('jn-admin');
let r = await o.req('POST', '/workspaces', {name: 'Req joins'}); const ws = r.json.workspace.id;
const link = async (body = {}) => (await o.req('POST', `/workspaces/${ws}/join-links`, {role: 'member', expiresInDays: 1, maxUses: 5, ...body})).json;
r = await a.req('POST', '/invites/accept', {token: (await link({role: 'admin'})).token}); expect('admin joins', r.status === 201, brief(r));

// same person twice
const l1 = await link({maxUses: 2});
const p1 = await user('jn-p1');
r = await p1.req('POST', '/invites/accept', {token: l1.token}); expect('first use 201', r.status === 201, brief(r));
r = await p1.req('POST', '/invites/accept', {token: l1.token}); expect('same person again: alreadyMember, no use consumed', r.status === 200 && r.json.alreadyMember, brief(r));
expect('uses == 1 after double use by same person', sql(`select uses from workspace_join_links where id=${l1.id}`) === '1', sql(`select uses from workspace_join_links where id=${l1.id}`));
// max uses
const p2 = await user('jn-p2'), p3 = await user('jn-p3');
r = await p2.req('POST', '/invites/accept', {token: l1.token}); expect('second distinct use 201', r.status === 201, brief(r));
r = await p3.req('POST', '/invites/accept', {token: l1.token}); expect('third use over maxUses=2 -> 404', r.status === 404, brief(r));
// expired
const l2 = await link(); sql(`update workspace_join_links set expires_at = now() - interval '1 minute' where id=${l2.id}`);
r = await p3.req('POST', '/invites/accept', {token: l2.token}); expect('expired link -> 404', r.status === 404, brief(r));
// revoked
const l3 = await link();
r = await o.req('DELETE', `/workspaces/${ws}/join-links/${l3.id}`); expect('owner revokes', r.status === 200, brief(r));
r = await p3.req('POST', '/invites/accept', {token: l3.token}); expect('revoked link -> 404', r.status === 404, brief(r));
// admin cannot revoke owner-made link
const l4 = await link();
r = await a.req('DELETE', `/workspaces/${ws}/join-links/${l4.id}`); expect('admin cannot revoke an owner-made link (404)', r.status === 404, brief(r));
// removed member cannot come back with an older link
r = await o.req('DELETE', `/workspaces/${ws}/members/${p2.id}`); expect('owner removes p2', r.status === 200, brief(r));
r = await p2.req('POST', '/invites/accept', {token: l4.token}); expect('removed member + link made before removal -> 404', r.status === 404, brief(r));
const l5 = await link();
r = await p2.req('POST', '/invites/accept', {token: l5.token}); expect('link made after removal works (re-invite)', r.status === 201, brief(r));
// demoted maker: links made by admin die when the admin is demoted
const al = (await a.req('POST', `/workspaces/${ws}/join-links`, {role: 'member', maxUses: 5})).json;
await o.req('PATCH', `/workspaces/${ws}/members/${a.id}`, {role: 'member'});
const p4 = await user('jn-p4');
r = await p4.req('POST', '/invites/accept', {token: al.token}); expect('link of a since-demoted admin -> 404', r.status === 404, brief(r));
await o.req('PATCH', `/workspaces/${ws}/members/${a.id}`, {role: 'admin'});

// member limit full (Free = 10). Members now: o, a, p1, p2 = 4. Fill to 10.
const big = await link({maxUses: 20});
const fill = [];
for (let i = 0; i < 6; i++) { const u = await user(`jn-fill${i}`); fill.push(u); r = await u.req('POST', '/invites/accept', {token: big.token}); }
expect('workspace member_count is 10', sql(`select member_count from workspaces where id=${ws}`) === '10', sql(`select member_count from workspaces where id=${ws}`));
const p5 = await user('jn-p5');
r = await p5.req('POST', '/invites/accept', {token: big.token}); expect('11th member refused 409 member_limit_reached', r.status === 409 && r.json.error === 'member_limit_reached', brief(r));
expect('the refused join did not consume a use', sql(`select uses from workspace_join_links where id=${big.id}`) === '6', sql(`select uses from workspace_join_links where id=${big.id}`));
r = await o.req('POST', `/workspaces/${ws}/join-links`, {role: 'member'}); expect('creating a link when full -> 409', r.status === 409, brief(r));
r = await o.req('POST', `/workspaces/${ws}/invites`, {role: 'member'}); expect('creating an invite when full -> 409 (same rule as links)', r.status === 409, brief(r));

// ---- email-bound invites (in a second workspace with room)
r = await o.req('POST', '/workspaces', {name: 'Req invites'}); const ws2 = r.json.workspace.id;
const q1 = await user('jn-q1'), q2 = await user('jn-q2');
const inv = async body => o.req('POST', `/workspaces/${ws2}/invites`, {role: 'member', expiresInDays: 1, ...body});
r = await inv({email: q1.email}); expect('bound invite created', r.status === 201, brief(r)); const i1 = r.json;
r = await q2.req('POST', '/invites/accept', {token: i1.token}); expect('bound invite, wrong account -> 404', r.status === 404, brief(r));
r = await q1.req('POST', '/invites/accept', {token: i1.token}); expect('bound invite, right account -> 201', r.status === 201, brief(r));
const q3 = await user('jn-q3');
r = await inv({}); const i2 = r.json;
r = await q2.req('POST', '/invites/accept', {token: i2.token}); expect('unbound invite used once', r.status === 201, brief(r));
r = await q3.req('POST', '/invites/accept', {token: i2.token}); expect('unbound invite used twice (other person) -> 404', r.status === 404, brief(r));
r = await inv({}); const i3 = r.json; sql(`update workspace_invites set expires_at = now() - interval '1 minute' where id=${i3.id}`);
r = await q3.req('POST', '/invites/accept', {token: i3.token}); expect('expired invite -> 404', r.status === 404, brief(r));
r = await inv({}); const i4 = r.json;
r = await o.req('DELETE', `/workspaces/${ws2}/invites/${i4.id}`); expect('revoke invite', r.status === 200, brief(r));
r = await q3.req('POST', '/invites/accept', {token: i4.token}); expect('accept after revoke -> 404', r.status === 404, brief(r));
r = await inv({email: q3.email, sendEmail: true}); expect('invite with sendEmail and no mail config: link still returned, status says not configured', r.status === 201 && r.json.token && /not_configured|preview/.test(JSON.stringify(r.json)), brief(r));
r = await o.req('POST', `/workspaces/${ws2}/invites`, {role: 'admin', email: 'BAD'}); expect('invalid invite email -> 422', r.status === 422, brief(r));
done();
