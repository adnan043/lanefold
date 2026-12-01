// Race tests: workspace seats, join links, invites, workspace and board creation caps.
// AUDIT_BASE=http://localhost:4398 node --import $S/repo/tests/load/lib/ts-hook.mjs race-seats.mjs
import {q, mkUsers, client, clients, race, log, end} from './lib.mjs';

const tag = `r${Date.now().toString(36)}`;
const N = 30;
const owner = (await mkUsers(`dba-${tag}-own`, 1))[0];
const others = await mkUsers(`dba-${tag}-u`, N);
const oc = await client(owner.email);
const cs = await clients(others);
const out = {};

async function newWs(name) {
  const r = await oc.ok('POST', '/workspaces', {name});
  return r.workspace.id;
}
const members = async ws => Number((await q('SELECT count(*) n FROM workspace_members WHERE workspace_id=$1', [ws]))[0].n);
const counter = async ws => Number((await q('SELECT member_count n FROM workspaces WHERE id=$1', [ws]))[0].n);

// 1. Last seat via a join link (free plan: 10 members). Owner + 8 filler = 9, one seat left; N people race.
{
  const ws = await newWs(`${tag} last-seat`);
  const filler = await mkUsers(`dba-${tag}-fill`, 8);
  for (const f of filler) await q(`INSERT INTO workspace_members (workspace_id,user_id,role,updated_at) VALUES ($1,$2,'member',now())`, [ws, f.id]);
  await q('UPDATE workspaces SET member_count = member_count + 8 WHERE id=$1', [ws]);
  const {token} = await oc.ok('POST', `/workspaces/${ws}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 100});
  const before = {members: await members(ws), counter: await counter(ws)};
  const {tally} = await race(N, i => cs[i].req('POST', '/invites/accept', {token}));
  out.lastSeatJoinLink = {before, tally, after: {members: await members(ws), counter: await counter(ws), uses: (await q('SELECT uses FROM workspace_join_links WHERE workspace_id=$1', [ws]))[0].uses}};
}

// 2. Join link max_uses = 3 on a pro workspace (room for 500); N people race.
{
  const ws = await newWs(`${tag} max-uses`);
  await q(`UPDATE workspaces SET plan='pro' WHERE id=$1`, [ws]);
  const {token} = await oc.ok('POST', `/workspaces/${ws}/join-links`, {role: 'member', expiresInDays: 7, maxUses: 3});
  const {tally} = await race(N, i => cs[i].req('POST', '/invites/accept', {token}));
  out.joinLinkMaxUses3 = {tally, after: {members: await members(ws), counter: await counter(ws), uses: (await q('SELECT uses FROM workspace_join_links WHERE workspace_id=$1', [ws]))[0].uses}};
}

// 3. One single-use invite (not bound to an email), N different people at once.
{
  const ws = await newWs(`${tag} invite-many`);
  await q(`UPDATE workspaces SET plan='pro' WHERE id=$1`, [ws]);
  const {token} = await oc.ok('POST', `/workspaces/${ws}/invites`, {role: 'member', expiresInDays: 7});
  const {tally} = await race(N, i => cs[i].req('POST', '/invites/accept', {token}));
  out.inviteSingleUseManyUsers = {tally, after: {members: await members(ws), counter: await counter(ws)}};
}

// 4. The same invite, the same user, N times at once.
{
  const ws = await newWs(`${tag} invite-same`);
  const {token} = await oc.ok('POST', `/workspaces/${ws}/invites`, {role: 'member', expiresInDays: 7});
  const {tally} = await race(N, () => cs[0].req('POST', '/invites/accept', {token}));
  out.inviteSameUser = {tally, after: {members: await members(ws), counter: await counter(ws)}};
}

// 5. Last seat via board access-request approval (guest seats capped at max_members): private board, cap filled to
//    max-1 with guest seats, N requesters, all approved at once by the owner.
{
  const ws = await newWs(`${tag} guest-seat`);
  const b = await oc.ok('POST', `/workspaces/${ws}/boards`, {name: 'private', visibility: 'private', lanes: ['A']});
  const boardId = b.board.id;
  const guests = await mkUsers(`dba-${tag}-g`, 9);
  for (const g of guests) await q(`INSERT INTO board_members (board_id,user_id,workspace_id,role) VALUES ($1,$2,$3,'member')`, [boardId, g.id, ws]);
  const reqs = [];
  for (let i = 0; i < N; i++) {
    const r = await cs[i].req('POST', `/boards/${boardId}/access-request`, {});
    reqs.push(r.status);
  }
  const ids = (await q(`SELECT id FROM board_access_requests WHERE board_id=$1 AND status='pending' ORDER BY id`, [boardId])).map(r => r.id);
  const guestsBefore = Number((await q(`SELECT count(DISTINCT user_id) n FROM board_members bm WHERE workspace_id=$1 AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=bm.workspace_id AND m.user_id=bm.user_id)`, [ws]))[0].n);
  const {tally} = await race(ids.length, i => oc.req('POST', `/access-requests/${ids[i]}/approve`, {role: 'member'}));
  const guestsAfter = Number((await q(`SELECT count(DISTINCT user_id) n FROM board_members bm WHERE workspace_id=$1 AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id=bm.workspace_id AND m.user_id=bm.user_id)`, [ws]))[0].n);
  out.guestSeatAccessApprove = {requestStatuses: [...new Set(reqs)], pending: ids.length, guestsBefore, tally, guestsAfter, cap: 10};
}

// 6. Workspace creation cap (10 per creator): one fresh user, N parallel creates.
{
  const u = (await mkUsers(`dba-${tag}-wscap`, 1))[0];
  const c = await client(u.email);
  const {tally} = await race(N, i => c.req('POST', '/workspaces', {name: `cap ${i}`}));
  out.workspaceCreateCap10 = {tally, owned: Number((await q('SELECT count(*) n FROM workspaces WHERE created_by=$1 AND archived_at IS NULL', [u.id]))[0].n)};
}

// 7. Board creation cap (20 per hour per user per workspace; plan pro so the 10-board free cap is not in the way).
{
  const ws = await newWs(`${tag} board-cap`);
  await q(`UPDATE workspaces SET plan='pro' WHERE id=$1`, [ws]);
  const {tally} = await race(40, i => oc.req('POST', `/workspaces/${ws}/boards`, {name: `b${i}`, visibility: 'workspace', lanes: ['A']}));
  out.boardCreatePerHour20 = {tally, boards: Number((await q('SELECT count(*) n FROM boards WHERE workspace_id=$1', [ws]))[0].n)};
}

// 8. Free plan board cap (10 open boards) under concurrency.
{
  const ws = await newWs(`${tag} free-board-cap`);
  const {tally} = await race(30, i => oc.req('POST', `/workspaces/${ws}/boards`, {name: `f${i}`, visibility: 'workspace', lanes: ['A']}));
  out.freePlanBoardCap10 = {tally, boards: Number((await q('SELECT count(*) n FROM boards WHERE workspace_id=$1 AND archived_at IS NULL AND inbox_of IS NULL', [ws]))[0].n)};
}

log(JSON.stringify(out, null, 2));
await end();
