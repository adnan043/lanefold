// Chat permissions: edit/delete/pin as non-author, admin moderation, viewer in board chat and channels, DM you are not in,
// DM with a non-member, idempotent send (clientId), deleted message stays deleted.
import {user, expect, brief, done, sql} from './lib.mjs';
const o = await user('ch-owner'), a = await user('ch-admin'), m = await user('ch-member'), m2 = await user('ch-member2'), v = await user('ch-viewer'), x = await user('ch-outsider');
let r = await o.req('POST', '/workspaces', {name: 'Req chat'}); const ws = r.json.workspace.id;
for (const [c, role] of [[a, 'admin'], [m, 'member'], [m2, 'member'], [v, 'viewer']]) { const l = await o.req('POST', `/workspaces/${ws}/join-links`, {role}); await c.req('POST', '/invites/accept', {token: l.json.token}); }
r = await o.req('GET', `/workspaces/${ws}/conversations`); const general = r.json.items.find(i => i.name === 'general').id;
const cid = () => `c${Date.now()}${Math.random().toString(36).slice(2, 12)}`;
const send = (c, conv, body, clientId = cid()) => c.req('POST', `/conversations/${conv}/messages`, {body, clientId});
r = await send(m, general, 'from member'); expect('member posts in #general', r.status === 201 || r.status === 200, brief(r));
const msg = r.json?.message?.id ?? r.json?.id;
r = await send(v, general, 'from viewer'); expect('viewer writing in a channel -> 403 (SPEC: channels member and up write)', r.status === 403, brief(r));
const key = cid();
const s1 = await send(m, general, 'idem', key), s2 = await send(m, general, 'idem', key);
expect('same clientId twice -> one message', (s1.json?.message?.id ?? s1.json?.id) === (s2.json?.message?.id ?? s2.json?.id) && sql(`select count(*) from messages where client_id='${key}'`) === '1', `${brief(s1)} | ${brief(s2)}`);
r = await m2.req('PATCH', `/messages/${msg}`, {body: 'hijack'}); expect('another member cannot edit my message', r.status === 403 || r.status === 404, brief(r));
r = await a.req('PATCH', `/messages/${msg}`, {body: 'admin edit'}); expect('even an admin cannot EDIT my message', r.status === 403 || r.status === 404, brief(r));
r = await m2.req('DELETE', `/messages/${msg}`); expect('another member cannot delete my message', r.status === 403 || r.status === 404, brief(r));
r = await m2.req('PUT', `/messages/${msg}/pin`); expect('a member cannot pin in a channel (moderators only)', r.status === 403, brief(r));
r = await a.req('PUT', `/messages/${msg}/pin`); expect('admin pins in a channel', r.status === 200, brief(r));
r = await a.req('DELETE', `/messages/${msg}`); expect('admin deletes any channel message (SPEC 5a)', r.status === 200, brief(r));
expect('admin delete is audited', Number(sql(`select count(*) from audit_events where action like 'chat.%' and target_id='${msg}'`)) >= 1 || Number(sql(`select count(*) from audit_events where action like '%message%' and meta::text like '%${msg}%'`)) >= 1, sql(`select string_agg(action, ',') from audit_events where meta::text like '%${msg}%' or target_id='${msg}'`));
r = await m.req('PATCH', `/messages/${msg}`, {body: 'resurrect'}); expect('author cannot edit a deleted message', r.status >= 400, brief(r));
r = await x.req('GET', `/conversations/${general}/messages`); expect('outsider cannot read #general (404)', r.status === 404, brief(r));
// DMs
r = await m.req('POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [m2.id]}); expect('member opens a DM', r.status === 201 || r.status === 200, brief(r));
const dm = r.json?.conversation?.id ?? r.json?.id;
r = await m.req('POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [m2.id]}); expect('opening the DM again is idempotent (same id)', (r.json?.conversation?.id ?? r.json?.id) === dm, brief(r));
r = await send(m, dm, 'secret'); const dmMsg = r.json?.message?.id ?? r.json?.id;
r = await a.req('GET', `/conversations/${dm}/messages`); expect('workspace admin cannot read a DM they are not in (404)', r.status === 404, brief(r));
r = await o.req('GET', `/conversations/${dm}/messages`); expect('workspace owner cannot read a DM they are not in (404)', r.status === 404, brief(r));
r = await send(a, dm, 'inject'); expect('cannot post into a DM you are not in (404)', r.status === 404, brief(r));
r = await a.req('DELETE', `/messages/${dmMsg}`); expect('admin cannot delete a DM message they are not in', r.status === 404 || r.status === 403, brief(r));
r = await m.req('POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [x.id]}); expect('DM with a non-member refused', r.status >= 400, brief(r));
r = await v.req('POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [m.id]}); console.log(`INFO viewer opens a DM :: ${brief(r)}`);
// board chat
r = await o.req('POST', `/workspaces/${ws}/boards`, {name: 'Chat board', lanes: ['A']}); const b = r.json.board.id;
r = await o.req('POST', `/boards/${b}/conversation`); const bc = r.json?.conversation?.id ?? r.json?.id; expect('board chat opened', !!bc, brief(r));
r = await v.req('POST', `/boards/${b}/conversation`); console.log(`INFO viewer opens board chat :: ${brief(r)}`);
r = await send(v, bc, 'viewer in board chat'); expect('viewer is read-only in board chat (403)', r.status === 403, brief(r));
r = await send(m, bc, 'member in board chat'); expect('member writes in board chat', r.status === 201 || r.status === 200, brief(r));
const bm = r.json?.message?.id ?? r.json?.id;
r = await v.req('GET', `/conversations/${bc}/messages`); expect('viewer reads board chat', r.status === 200, brief(r));
r = await v.req('PUT', `/messages/${bm}/reactions`, {emoji: '👍'}); console.log(`INFO viewer reacts in board chat :: ${brief(r)}`);
// private board chat: a member without a seat
await o.req('PATCH', `/boards/${b}`, {visibility: 'private'});
r = await m2.req('GET', `/conversations/${bc}/messages`); expect('board made private: member without a seat cannot read its chat', r.status === 404, brief(r));
r = await m.req('GET', `/conversations/${bc}/messages`); expect('...nor can the earlier poster without a seat', r.status === 404, brief(r));
// member removed from workspace keeps nothing
await o.req('DELETE', `/workspaces/${ws}/members/${m2.id}`);
r = await m2.req('GET', `/conversations/${dm}/messages`); expect('removed member cannot read their old DM (404)', r.status === 404, brief(r));
done();
