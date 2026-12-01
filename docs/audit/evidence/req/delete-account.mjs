// Account deletion: preflight blockers vs what POST /site-api/auth/delete-account actually does.
import {user, expect, brief, done, sql} from './lib.mjs';
const PW = 'Audit-Only-2026!x';
const del = c => c.req('POST', '/auth/delete-account', {password: PW, confirm: 'DELETE'});
// 1. owner of a shared workspace
const a = await user('da-owner'), b = await user('da-member');
let r = await a.req('POST', '/workspaces', {name: 'Shared'}); const ws = r.json.workspace.id;
const l = await a.req('POST', `/workspaces/${ws}/join-links`, {role: 'member'}); await b.req('POST', '/invites/accept', {token: l.json.token});
r = await a.req('GET', '/account/delete-preflight'); expect('preflight: owner of a shared workspace is blocked (last_workspace_owner)', r.json?.canDelete === false && JSON.stringify(r.json).includes('last_workspace_owner'), brief(r));
r = await del(a); expect('delete-account by that owner is refused and the account stays', r.status >= 400 && sql(`select count(*) from users where id=${a.id}`) === '1', `${brief(r)} user rows=${sql(`select count(*) from users where id=${a.id}`)}`);
expect('...with a clear reason, not a generic 500 (design Q5 accepted a generic error)', r.status !== 500, brief(r));
// 2. sole member of a workspace that has ever held a card (archived since): can it ever be emptied?
const c = await user('da-solo');
r = await c.req('POST', '/workspaces', {name: 'Solo'}); const ws2 = r.json.workspace.id;
r = await c.req('POST', `/workspaces/${ws2}/boards`, {name: 'Mine', lanes: ['A']}); const bid = r.json.board.id;
const lane = (await c.req('GET', `/boards/${bid}`)).json.lanes[0].id;
const card = (await c.req('POST', `/lanes/${lane}/cards`, {title: 'one card'})).json.items[0].id;
await c.req('POST', `/cards/${card}/archive`); await c.req('PATCH', `/boards/${bid}`, {archived: true});
r = await c.req('GET', '/account/delete-preflight'); expect('preflight after archiving the only card and board: still blocked (workspace_needs_action)', JSON.stringify(r.json).includes('workspace_needs_action'), brief(r));
for (const [m, p] of [['DELETE', `/cards/${card}`], ['DELETE', `/boards/${bid}`], ['DELETE', `/workspaces/${ws2}`], ['DELETE', `/lanes/${lane}`]]) {
  r = await c.req(m, p); console.log(`INFO is there a way to empty it? ${m} ${p} :: ${r.status}`);
}
r = await del(c); expect('a solo user who once made a card can delete their account (right to erasure)', r.status === 200, brief(r));
// 3. sole member, untouched workspace -> deleted with the account
const d = await user('da-empty');
r = await d.req('POST', '/workspaces', {name: 'Empty'}); const ws3 = r.json.workspace.id;
r = await del(d); expect('solo user with an empty workspace deletes their account', r.status === 200, brief(r));
expect('their empty workspace went with them', sql(`select count(*) from workspaces where id=${ws3}`) === '0', sql(`select count(*) from workspaces where id=${ws3}`));
// 4. plain member with comments in someone else's workspace
r = await a.req('POST', `/workspaces/${ws}/boards`, {name: 'Team', lanes: ['A']}); const tb = r.json.board.id;
const tl = (await a.req('GET', `/boards/${tb}`)).json.lanes[0].id;
const tc = (await a.req('POST', `/lanes/${tl}/cards`, {title: 't'})).json.items[0].id;
await b.req('POST', `/cards/${tc}/comments`, {body: 'by b'});
await a.req('PUT', `/cards/${tc}/members/${b.id}`);
r = await del(b); expect('a plain member deletes their account', r.status === 200, brief(r));
expect('their comment is kept with no author', sql(`select count(*) from comments where card_id=${tc} and author_id is null`) === '1', sql(`select count(*)||'/'||count(author_id) from comments where card_id=${tc}`));
expect('workspace member_count drops to 1', sql(`select member_count from workspaces where id=${ws}`) === '1', sql(`select member_count from workspaces where id=${ws}`));
expect('their card assignment is gone', sql(`select count(*) from card_members where card_id=${tc}`) === '0', sql(`select count(*) from card_members where card_id=${tc}`));
// 5. after b is gone, a is the sole member of a workspace WITH content -> blocked again, with no way to empty it
r = await a.req('GET', '/account/delete-preflight'); console.log(`INFO owner after the team left :: ${JSON.stringify(r.json?.blockers ?? r.json).slice(0, 200)}`);
done();
