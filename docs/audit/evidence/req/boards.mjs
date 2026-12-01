// Boards: create (roles, Free open-board limit), archive/restore, duplicate, visibility private<->workspace,
// public share create/rotate/revoke + old token, board guests (invite link, email invite, remove), access requests.
import {user, expect, brief, done, sql, Client} from './lib.mjs';
const o = await user('bd-owner'), m = await user('bd-member'), v = await user('bd-viewer'), g = await user('bd-guest'), x = await user('bd-outsider');
let r = await o.req('POST', '/workspaces', {name: 'Req boards'}); const ws = r.json.workspace.id;
for (const [c, role] of [[m, 'member'], [v, 'viewer']]) { const l = await o.req('POST', `/workspaces/${ws}/join-links`, {role}); await c.req('POST', '/invites/accept', {token: l.json.token}); }

r = await v.req('POST', `/workspaces/${ws}/boards`, {name: 'by viewer'}); expect('viewer cannot create a board (403)', r.status === 403, brief(r));
r = await m.req('POST', `/workspaces/${ws}/boards`, {name: 'Member private', visibility: 'private', lanes: ['A', 'B']}); expect('member creates a private board', r.status === 201, brief(r));
const priv = r.json.board.id;
r = await v.req('GET', `/boards/${priv}`); expect('viewer cannot see a private board they have no seat on (404)', r.status === 404, brief(r));
r = await o.req('GET', `/boards/${priv}`); expect('workspace owner sees every private board', r.status === 200, brief(r));
r = await x.req('GET', `/boards/${priv}`); expect('outsider 404', r.status === 404, brief(r));

// Free plan open-board limit = 10
const boards = [priv];
for (let i = 0; i < 9; i++) { r = await o.req('POST', `/workspaces/${ws}/boards`, {name: `B${i}`, lanes: ['To do']}); boards.push(r.json?.board?.id); }
r = await o.req('POST', `/workspaces/${ws}/boards`, {name: 'B11'}); expect('11th open board refused on Free (409 board_limit_reached)', r.status === 409 && r.json.error === 'board_limit_reached', brief(r));
r = await o.req('POST', `/boards/${boards[1]}/duplicate`, {cards: false}); expect('duplicate also refused at the board limit', r.status === 409, brief(r));
r = await o.req('PATCH', `/boards/${boards[1]}`, {archived: true}); expect('archive a board', r.status === 200, brief(r));
r = await o.req('POST', `/boards/${boards[2]}/duplicate`, {cards: true}); expect('duplicate after freeing a slot', r.status === 201 || r.status === 200, brief(r));
r = await o.req('PATCH', `/boards/${boards[1]}`, {archived: false}); expect('restore refused while at the limit (409)', r.status === 409, brief(r));
r = await o.req('GET', `/workspaces/${ws}/boards/archived`); expect('archived boards listed', r.status === 200 && JSON.stringify(r.json).includes(`"id":${boards[1]}`), brief(r));
r = await m.req('PATCH', `/boards/${boards[3]}`, {archived: true}); expect('workspace member (board member, not admin) cannot archive someone else\'s board (403)', r.status === 403, brief(r));

// visibility private <-> workspace
const wb = boards[3];
r = await m.req('GET', `/boards/${wb}`); expect('member sees a workspace board', r.status === 200, brief(r));
r = await o.req('PATCH', `/boards/${wb}`, {visibility: 'private'}); expect('owner makes it private', r.status === 200, brief(r));
r = await m.req('GET', `/boards/${wb}`); expect('member without a seat loses it (404)', r.status === 404, brief(r));
r = await o.req('PATCH', `/boards/${wb}`, {visibility: 'workspace'}); expect('back to workspace', r.status === 200, brief(r));
r = await m.req('GET', `/boards/${wb}`); expect('member sees it again', r.status === 200, brief(r));

// public share link
r = await o.req('POST', `/boards/${priv}/share`); expect('share link on a private board refused (409)', r.status === 409, brief(r));
r = await m.req('POST', `/boards/${wb}/share`); expect('board member (not admin) cannot share (403)', r.status === 403, brief(r));
r = await o.req('POST', `/boards/${wb}/share`, {}); expect('owner creates a share link', r.status === 201 || r.status === 200, brief(r));
const tok1 = r.json?.url?.match(/\/b\/([^/]+)\//)?.[1];
const anon = new Client();
r = await anon.req('GET', `/public/boards/${tok1}`); expect('anonymous reads the public board API', r.status === 200, brief(r));
r = await anon.req('GET', `/b/${tok1}/`); expect('anonymous /b/<token>/ page 200', r.status === 200, `${r.status}`);
r = await o.req('POST', `/boards/${wb}/share`, {}); const tok2 = r.json?.url?.match(/\/b\/([^/]+)\//)?.[1];
expect('rotate gives a new token', r.status < 300 && tok2 && tok2 !== tok1, brief(r));
r = await anon.req('GET', `/public/boards/${tok1}`); expect('old token dead after rotate (404)', r.status === 404, brief(r));
r = await anon.req('GET', `/public/boards/${tok2}`); expect('new token works', r.status === 200, brief(r));
r = await o.req('DELETE', `/boards/${wb}/share`); expect('revoke', r.status === 200, brief(r));
r = await anon.req('GET', `/public/boards/${tok2}`); expect('revoked token 404', r.status === 404, brief(r));
r = await anon.req('GET', `/b/${tok2}/`); expect('revoked /b/ page is a 404', r.status === 404, `${r.status}`);
r = await o.req('POST', `/boards/${wb}/share`, {}); const tok3 = r.json?.url?.match(/\/b\/([^/]+)\//)?.[1];
await o.req('PATCH', `/boards/${wb}`, {visibility: 'private'});
r = await anon.req('GET', `/public/boards/${tok3}`); expect('making the board private kills the share link', r.status === 404, brief(r));
await o.req('PATCH', `/boards/${wb}`, {visibility: 'public'});
r = await anon.req('GET', `/public/boards/${tok3}`); expect('setting it public again does NOT revive the old token', r.status === 404, brief(r));
await o.req('PATCH', `/boards/${wb}`, {visibility: 'workspace'});

// board guests via invite link
r = await o.req('POST', `/boards/${wb}/invite-link`, {role: 'member'}); expect('board invite link', r.status === 201, brief(r));
const bl = r.json.url.match(/bl_[A-Za-z0-9_-]{43}/)[0];
r = await g.req('POST', '/invites/accept', {token: bl}); expect('outsider joins as board guest', r.status === 201 && r.json.guest === true, brief(r));
r = await g.req('GET', `/boards/${wb}`); expect('guest opens that board', r.status === 200, brief(r));
r = await g.req('GET', `/workspaces/${ws}/boards`); expect('guest cannot list workspace boards (404)', r.status === 404, brief(r));
r = await g.req('GET', `/boards/${boards[4]}`); expect('guest cannot open another board of the workspace (404)', r.status === 404, brief(r));
r = await g.req('GET', `/workspaces/${ws}/conversations`); expect('guest has no workspace chat (404)', r.status === 404, brief(r));
r = await o.req('DELETE', `/boards/${wb}/members/${g.id}`); expect('owner removes the guest', r.status === 200, brief(r));
r = await g.req('GET', `/boards/${wb}`); expect('removed guest loses access (404)', r.status === 404, brief(r));
r = await g.req('POST', '/invites/accept', {token: bl}); expect('removed guest cannot come back with the same board link', r.status === 404, brief(r));
r = await o.req('DELETE', `/boards/${wb}/invite-link`); expect('owner deletes the board link', r.status === 200, brief(r));
const g2 = await user('bd-guest2');
r = await g2.req('POST', '/invites/accept', {token: bl}); expect('deleted board link -> 404', r.status === 404, brief(r));
// board email invite to an outsider (guest)
r = await o.req('POST', `/boards/${wb}/invites`, {email: g2.email, role: 'admin'}); expect('board email invite', r.status === 201 || r.status === 200, brief(r));
const iv = r.json?.link?.match(/iv_[A-Za-z0-9_-]{43}/)?.[0] ?? r.json?.token;
r = await x.req('POST', '/invites/accept', {token: iv}); expect('board invite bound to email: wrong account 404', r.status === 404, brief(r));
r = await g2.req('POST', '/invites/accept', {token: iv}); expect('board invite: guest seated, never board admin', r.status === 201 && r.json.role === 'member', brief(r));

// access requests
const ar = await user('bd-asker');
r = await ar.req('POST', `/boards/${priv}/access-request`); expect('outsider asks for access (202 pending)', r.status === 202, brief(r));
r = await ar.req('POST', `/boards/${priv}/access-request`); expect('asks twice: still one pending row', r.status === 202 && sql(`select count(*) from board_access_requests where board_id=${priv} and user_id=${ar.id}`) === '1', brief(r));
r = await ar.req('POST', `/boards/999999/access-request`); expect('request for a missing board looks the same (202)', r.status === 202, brief(r));
r = await m.req('GET', `/boards/${priv}/access-requests`); const reqId = r.json?.items?.[0]?.id; expect('board admin sees the request', r.status === 200 && reqId, brief(r));
r = await v.req('POST', `/access-requests/${reqId}/approve`, {role: 'member'}); expect('viewer cannot approve (404: cannot see private board)', r.status === 404, brief(r));
r = await m.req('POST', `/access-requests/${reqId}/decline`); expect('decline', r.status === 200, brief(r));
r = await m.req('POST', `/access-requests/${reqId}/approve`, {role: 'member'}); expect('approve after decline -> refused (404)', r.status === 404, brief(r));
r = await ar.req('POST', `/boards/${priv}/access-request`); expect('ask again soon after decline: quiet, stays declined', r.status === 202 && sql(`select status from board_access_requests where id=${reqId}`) === 'declined', brief(r) + ' status=' + sql(`select status from board_access_requests where id=${reqId}`));
sql(`update board_access_requests set status='pending', decided_at=null where id=${reqId}`);
r = await m.req('POST', `/access-requests/${reqId}/approve`, {role: 'admin'}); expect('approve with role admin -> 422 (member or viewer only)', r.status === 422, brief(r));
r = await m.req('POST', `/access-requests/${reqId}/approve`, {role: 'member'}); expect('approve seats the guest', r.status === 200 || r.status === 201, brief(r));
r = await m.req('POST', `/access-requests/${reqId}/approve`, {role: 'member'}); expect('approve twice -> 404', r.status === 404, brief(r));
r = await ar.req('GET', `/boards/${priv}`); expect('approved guest opens the private board', r.status === 200, brief(r));
// requester no longer active
const ia = await user('bd-inactive');
await ia.req('POST', `/boards/${priv}/access-request`);
sql(`update users set status='disabled' where id=${ia.id}`);
r = await m.req('GET', `/boards/${priv}/access-requests`); expect('inactive requester hidden from the list', r.status === 200 && !JSON.stringify(r.json).includes(`"userId":${ia.id}`), brief(r));
const iaReq = sql(`select id from board_access_requests where board_id=${priv} and user_id=${ia.id}`);
r = await m.req('POST', `/access-requests/${iaReq}/approve`, {role: 'member'}); expect('approve an inactive requester -> 404', r.status === 404, brief(r));
done();
