// Over the member limit -> grace -> read-only. Simulates a downgrade the way the plan sweep does it (plan pro -> free
// with 11 members), then expires grace, then probes every kind of write. Expected (SPEC §10, entitlements.ts):
// content writes 409 workspace_read_only; reads, removing members, leaving, checkout and access-revoking still work.
import {user, expect, brief, done, sql} from './lib.mjs';
const o = await user('ro-owner'), m = await user('ro-member');
let r = await o.req('POST', '/workspaces', {name: 'Req readonly'}); const ws = r.json.workspace.id;
sql(`update workspaces set plan='pro' where id=${ws}`);
let l = await o.req('POST', `/workspaces/${ws}/join-links`, {role: 'member', maxUses: 20});
await m.req('POST', '/invites/accept', {token: l.json.token});
const extra = [];
for (let i = 0; i < 9; i++) { const u = await user(`ro-fill${i}`); extra.push(u); await u.req('POST', '/invites/accept', {token: l.json.token}); }
expect('11 members on pro', sql(`select member_count from workspaces where id=${ws}`) === '11', sql(`select member_count from workspaces where id=${ws}`));
// setup content while healthy
r = await o.req('POST', `/workspaces/${ws}/boards`, {name: 'RO', lanes: ['A', 'B']}); const b = r.json.board.id;
r = await o.req('POST', `/workspaces/${ws}/boards`, {name: 'RO2', lanes: ['A']}); const b2 = r.json.board.id;
r = await o.req('POST', `/workspaces/${ws}/boards`, {name: 'RO3', lanes: ['A']}); const b3 = r.json.board.id;
r = await o.req('GET', `/boards/${b3}`); const l3 = r.json.lanes[0].id;
r = await o.req('GET', `/boards/${b}`); const [la, lb] = r.json.lanes.map(x => x.id);
r = await o.req('GET', `/boards/${b2}`); const l2 = r.json.lanes[0].id;
r = await o.req('POST', `/lanes/${la}/cards`, {title: 'c1'}); const card = r.json.items[0].id;
r = await m.req('POST', `/cards/${card}/comments`, {body: 'hello'}); const comment = r.json?.comment?.id ?? r.json?.id;
r = await o.req('GET', `/workspaces/${ws}/conversations`); const general = r.json.items[0].id;
r = await m.req('POST', `/conversations/${general}/messages`, {body: 'hi', clientId: `c${Date.now()}aaaaaaa`}); const msg = r.json?.message?.id ?? r.json?.id;
r = await o.req('POST', `/boards/${b}/labels`, {name: 'L', colorHex: '#ff0000'}); const label = r.json.label.id;
r = await m.req('POST', `/boards/${b}/access-request`); // member already has access; for approve we use an outsider
const asker = await user('ro-asker');
await o.req('PATCH', `/boards/${b2}`, {visibility: 'private'});
await asker.req('POST', `/boards/${b2}/access-request`);
const reqId = sql(`select id from board_access_requests where board_id=${b2} and user_id=${asker.id}`);

// downgrade like the sweep, then the first read starts grace
sql(`update workspaces set plan='free' where id=${ws}`);
r = await o.req('GET', `/workspaces/${ws}/billing`);
const e = r.json.entitlements;
expect('downgraded workspace over its limit is in grace (not read-only yet)', e.overLimit && e.inGrace && !e.readOnly && e.graceUntil, {overLimit: e.overLimit, inGrace: e.inGrace, readOnly: e.readOnly, graceUntil: e.graceUntil});
r = await o.req('POST', `/lanes/${la}/cards`, {title: 'in grace'}); expect('writes still work in grace', r.status === 201, brief(r));
const outsider = await user('ro-late');
r = await o.req('POST', `/workspaces/${ws}/join-links`, {role: 'member'}); expect('no new join links while over the limit', r.status === 409, brief(r));

// grace over
sql(`update workspaces set grace_until = now() - interval '1 minute' where id=${ws}`);
r = await o.req('GET', `/workspaces/${ws}/billing`); expect('grace over -> readOnly', r.json.entitlements.readOnly === true, r.json.entitlements);
const cid = () => `c${Date.now()}${Math.random().toString(36).slice(2, 10)}`;
const probes = [
  // [label, client, method, path, body, mustBlock]
  ['create board', o, 'POST', `/workspaces/${ws}/boards`, {name: 'x'}, true],
  ['rename board', o, 'PATCH', `/boards/${b}`, {name: 'renamed'}, true],
  ['rename workspace', o, 'PATCH', `/workspaces/${ws}`, {name: 'renamed ws'}, true],
  ['add lane', o, 'POST', `/boards/${b}/lanes`, {name: 'L3'}, true],
  ['edit lane (WIP)', o, 'PATCH', `/lanes/${la}`, {wipLimit: 3}, true],
  ['add card', m, 'POST', `/lanes/${la}/cards`, {title: 'x'}, true],
  ['edit card', m, 'PATCH', `/cards/${card}`, {title: 'y'}, true],
  ['card details (description)', m, 'PATCH', `/cards/${card}/details`, {descriptionMd: 'z'}, true],
  ['move card', m, 'POST', `/cards/${card}/move`, {laneId: lb}, true],
  ['comment', m, 'POST', `/cards/${card}/comments`, {body: 'x'}, true],
  ['edit comment', m, 'PATCH', `/comments/${comment}`, {body: 'edited'}, true],
  ['comment reaction', m, 'PUT', `/comments/${comment}/reactions`, {emoji: '👍'}, true],
  ['checklist', m, 'POST', `/cards/${card}/checklists`, {title: 'x'}, true],
  ['link attachment', m, 'POST', `/cards/${card}/attachments/link`, {url: 'https://example.com'}, true],
  ['add label to card', m, 'PUT', `/cards/${card}/labels/${label}`, undefined, true],
  ['assign member', m, 'PUT', `/cards/${card}/members/${m.id}`, undefined, true],
  ['new label', o, 'POST', `/boards/${b}/labels`, {name: 'N', colorHex: '#00ff00'}, true],
  ['custom field', o, 'POST', `/boards/${b}/fields`, {name: 'F', type: 'text'}, true],
  ['copy card', m, 'POST', `/cards/${card}/copy`, {}, true],
  ['copy card to other board', m, 'POST', `/cards/${card}/copy-to-board`, {boardId: b3, laneId: l3}, true],
  ['duplicate board', o, 'POST', `/boards/${b}/duplicate`, {cards: true}, true],
  ['copy lane', o, 'POST', `/lanes/${la}/copy`, {name: 'copy'}, true],
  ['sort lane', o, 'POST', `/lanes/${la}/sort`, {by: 'name'}, true],
  ['bulk', o, 'POST', `/boards/${b}/cards/bulk`, {cardIds: [card], action: 'set_priority', priority: 'high'}, true],
  ['recurrence', m, 'PUT', `/cards/${card}/recurrence`, {frequency: 'daily', interval: 1, startOn: new Date(Date.now() + 86400000).toISOString().slice(0, 10)}, true],
  ['card template', o, 'POST', `/cards/${card}/save-template`, {name: 'T'}, true],
  ['saved filter', m, 'POST', `/boards/${b}/saved-filters`, {name: 'F', filter: {text: 'a'}}, true],
  ['flow', o, 'POST', `/boards/${b}/flows`, {name: 'F', trigger: {kind: 'card_created'}, actions: [{type: 'add_label', labelId: label}]}, true],
  ['stale days', o, 'PUT', `/boards/${b}/stale-days`, {staleDays: 7}, true],
  ['channel message', m, 'POST', `/conversations/${general}/messages`, {body: 'x', clientId: cid()}, true],
  ['edit message', m, 'PATCH', `/messages/${msg}`, {body: 'edited'}, true],
  ['message reaction', o, 'PUT', `/messages/${msg}/reactions`, {emoji: '👍'}, true],
  ['pin message', o, 'PUT', `/messages/${msg}/pin`, undefined, true],
  ['new channel', o, 'POST', `/workspaces/${ws}/conversations`, {kind: 'channel', name: 'new'}, true],
  ['DM', m, 'POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [o.id]}, true],
  ['card from message', o, 'POST', `/messages/${msg}/card`, {laneId: la}, true],
  ['board invite link', o, 'POST', `/boards/${b}/invite-link`, {role: 'member'}, true],
  ['board email invite', o, 'POST', `/boards/${b}/invites`, {email: outsider.email, role: 'member'}, true],
  ['workspace invite', o, 'POST', `/workspaces/${ws}/invites`, {role: 'member'}, true],
  ['approve access request', o, 'POST', `/access-requests/${reqId}/approve`, {role: 'member'}, true],
  ['public share link', o, 'POST', `/boards/${b}/share`, {}, true],
  ['trello import dry-run', o, 'POST', `/workspaces/${ws}/import/trello/dry-run`, {lanes: 1, labels: 0, cards: 1, maxLaneCards: 1, checklists: 0, comments: 0}, null],
  // must still work
  ['archive card (only takes away?)', m, 'POST', `/cards/${card}/archive`, undefined, null],
  ['star board (personal)', m, 'PUT', `/boards/${b}/star`, undefined, false],
  ['change member role', o, 'PATCH', `/workspaces/${ws}/members/${extra[0].id}`, {role: 'viewer'}, null],
  ['remove a member (the way back under the limit)', o, 'DELETE', `/workspaces/${ws}/members/${extra[1].id}`, undefined, false],
  ['leave the workspace', extra[2], 'POST', `/workspaces/${ws}/leave`, undefined, false],
  ['checkout (the way to pay out of read-only)', o, 'POST', `/workspaces/${ws}/billing/checkout`, {plan: 'pro'}, false],
  ['export JSON (read, board admin)', o, 'GET', `/boards/${b}/export.json`, undefined, false],
  ['make board private (revoke)', o, 'PATCH', `/boards/${b2}`, {visibility: 'private'}, false],
];
for (const [label, c, method, path, body, mustBlock] of probes) {
  r = await c.req(method, path, body);
  const blocked = r.status === 409 && r.json?.error === 'workspace_read_only';
  const tag = `read-only: ${label}`;
  if (mustBlock === true) expect(`${tag} is refused (409 workspace_read_only)`, blocked, brief(r));
  else if (mustBlock === false) expect(`${tag} still works (not refused as read-only)`, !blocked, brief(r));
  else console.log(`INFO ${tag} :: ${brief(r)}`);
}
// heal: members now 9 (one removed, one left) -> back under 10 -> writes again
r = await o.req('GET', `/workspaces/${ws}/billing`); expect('back under the limit heals at once', r.json.entitlements.readOnly === false && r.json.entitlements.overLimit === false, {members: r.json.entitlements.usage.members, readOnly: r.json.entitlements.readOnly});
done();
