// Lanes and cards: archive/restore, move/copy to another board (incl. a private board without a seat, another workspace,
// an archived board), WIP limit, card templates (cross-workspace, private board), recurring card rule, Flows (role,
// run, counter), viewer writes.
import {user, expect, brief, done, sql} from './lib.mjs';
const o = await user('cd-owner'), m = await user('cd-member'), v = await user('cd-viewer'), x = await user('cd-other');
let r = await o.req('POST', '/workspaces', {name: 'Req cards'}); const ws = r.json.workspace.id;
for (const [c, role] of [[m, 'member'], [v, 'viewer']]) { const l = await o.req('POST', `/workspaces/${ws}/join-links`, {role}); await c.req('POST', '/invites/accept', {token: l.json.token}); }
const mkBoard = async (c, wsId, name, extra = {}) => { const res = await c.req('POST', `/workspaces/${wsId}/boards`, {name, lanes: ['A', 'B'], ...extra}); const id = res.json.board.id; const g = await c.req('GET', `/boards/${id}`); return {id, lanes: g.json.lanes.map(l => l.id)}; };
const B = await mkBoard(o, ws, 'Main'), P = await mkBoard(o, ws, 'Secret', {visibility: 'private'}), A = await mkBoard(o, ws, 'ToArchive');
await o.req('PATCH', `/boards/${A.id}`, {archived: true});
// other workspace where m is also a member
r = await x.req('POST', '/workspaces', {name: 'Other ws'}); const ws2 = r.json.workspace.id;
const l2 = await x.req('POST', `/workspaces/${ws2}/join-links`, {role: 'member'}); await m.req('POST', '/invites/accept', {token: l2.json.token});
const W2 = await mkBoard(x, ws2, 'Other board');

r = await m.req('POST', `/lanes/${B.lanes[0]}/cards`, {titles: ['one', 'two', 'three']}); expect('multi-line add creates 3 cards', r.status === 201 && r.json.items.length === 3, brief(r));
const [c1, c2, c3] = r.json.items.map(i => i.id);
r = await v.req('POST', `/lanes/${B.lanes[0]}/cards`, {title: 'x'}); expect('viewer cannot add cards (403)', r.status === 403, brief(r));
r = await v.req('POST', `/cards/${c1}/move`, {laneId: B.lanes[1]}); expect('viewer cannot move cards (403)', r.status === 403, brief(r));
// archive / restore
r = await m.req('POST', `/cards/${c3}/archive`); expect('archive card', r.status === 200, brief(r));
r = await m.req('GET', `/boards/${B.id}/archived-cards`); expect('archived card listed', r.status === 200 && JSON.stringify(r.json).includes(`"id":${c3}`), brief(r));
r = await m.req('POST', `/cards/${c3}/restore`); expect('restore card', r.status === 200, brief(r));
r = await m.req('POST', `/cards/${c3}/restore`); expect('restore twice is harmless', r.status < 500, brief(r));
r = await o.req('POST', `/lanes/${B.lanes[1]}/archive`); expect('archive lane', r.status === 200, brief(r));
r = await m.req('POST', `/cards/${c1}/move`, {laneId: B.lanes[1]}); expect('move into an archived lane refused', r.status >= 400 && r.status < 500, brief(r));
r = await o.req('POST', `/lanes/${B.lanes[1]}/restore`); expect('restore lane', r.status === 200, brief(r));
// WIP limit (visual meter per SPEC)
r = await o.req('PATCH', `/lanes/${B.lanes[1]}`, {wipLimit: 1}); expect('set WIP limit 1', r.status === 200, brief(r));
await m.req('POST', `/cards/${c1}/move`, {laneId: B.lanes[1]});
r = await m.req('POST', `/cards/${c2}/move`, {laneId: B.lanes[1]}); console.log(`INFO WIP limit is a visual meter only; moving a 2nd card into a WIP-1 lane :: ${brief(r)}`);
// move / copy to another board
r = await m.req('POST', `/cards/${c1}/move-to-board`, {boardId: P.id, laneId: P.lanes[0]}); expect('move into a private board without a seat -> 404', r.status === 404, brief(r));
r = await m.req('POST', `/cards/${c1}/copy-to-board`, {boardId: P.id, laneId: P.lanes[0]}); expect('copy into a private board without a seat -> 404', r.status === 404, brief(r));
r = await m.req('POST', `/cards/${c1}/move-to-board`, {boardId: W2.id, laneId: W2.lanes[0]}); expect('move into a board of ANOTHER workspace (even one I belong to) -> 404', r.status === 404, brief(r));
r = await m.req('POST', `/cards/${c1}/copy-to-board`, {boardId: W2.id, laneId: W2.lanes[0]}); expect('copy into another workspace -> 404', r.status === 404, brief(r));
r = await o.req('POST', `/cards/${c1}/move-to-board`, {boardId: A.id, laneId: A.lanes[0]}); expect('move into an archived board -> 409', r.status === 409, brief(r));
r = await o.req('POST', `/cards/${c1}/move-to-board`, {boardId: P.id, laneId: B.lanes[0]}); expect('lane of another board -> refused', r.status >= 400 && r.status < 500, brief(r));
r = await o.req('POST', `/cards/${c1}/move-to-board`, {boardId: P.id, laneId: P.lanes[0]}); expect('owner moves a card to the private board', r.status === 200, brief(r));
r = await m.req('GET', `/cards/${c1}/detail`); expect('member loses sight of the moved card (404)', r.status === 404, brief(r));
r = await o.req('POST', `/cards/${c2}/copy-to-board`, {boardId: P.id, laneId: P.lanes[0]}); expect('copy to board', r.status === 201 || r.status === 200, brief(r));
// templates
r = await m.req('POST', `/cards/${c2}/save-template`, {name: 'Tpl'}); expect('member saves a template', r.status === 201, brief(r)); const tpl = r.json?.item?.id;
r = await o.req('GET', `/boards/${P.id}`); const pcard = (await o.req('GET', `/lanes/${P.lanes[0]}/cards`)).json?.items?.[0]?.id;
r = await o.req('POST', `/cards/${pcard}/save-template`, {name: 'From private'}); expect('template from a private board needs sharePrivate (409)', r.status === 409, brief(r));
r = await x.req('POST', `/workspaces/${ws2}/boards`, {name: 'x2', lanes: ['A']});
const xb = r.json.board.id; const xl = (await x.req('GET', `/boards/${xb}`)).json.lanes[0].id;
const xc = (await x.req('POST', `/lanes/${xl}/cards`, {title: 'x'})).json.items[0].id;
r = await x.req('POST', `/cards/${xc}/apply-template`, {templateId: tpl}); expect('apply a template of another workspace -> 404', r.status === 404, brief(r));
r = await v.req('DELETE', `/card-templates/${tpl}`); expect('viewer cannot delete a template', r.status === 403 || r.status === 404, brief(r));
r = await o.req('DELETE', `/card-templates/${tpl}`); expect('workspace owner deletes a member template', r.status === 200, brief(r));
// recurrence
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
r = await v.req('PUT', `/cards/${c3}/recurrence`, {frequency: 'weekly', interval: 1, startOn: tomorrow}); expect('viewer cannot set a repeat rule (403)', r.status === 403, brief(r));
r = await m.req('PUT', `/cards/${c3}/recurrence`, {frequency: 'weekly', interval: 1, startOn: '2020-01-01'}); expect('repeat rule in the past -> 422', r.status === 422, brief(r));
r = await m.req('PUT', `/cards/${c3}/recurrence`, {frequency: 'weekly', interval: 1, startOn: tomorrow}); expect('member sets a weekly repeat rule', r.status === 200 || r.status === 201, brief(r));
// flows
r = await o.req('POST', `/boards/${B.id}/labels`, {name: 'Auto', colorHex: '#00aa00'}); const label = r.json.label.id;
r = await m.req('POST', `/boards/${B.id}/flows`, {name: 'F', trigger: {kind: 'card_created'}, actions: [{type: 'add_label', labelId: label}]}); expect('board member (not board admin) cannot create a flow (403)', r.status === 403, brief(r));
r = await o.req('POST', `/boards/${B.id}/flows`, {name: 'F', trigger: {kind: 'card_created', laneId: B.lanes[0]}, actions: [{type: 'add_label', labelId: label}, {type: 'notify', target: 'user', userId: x.id}]}); expect('flow notifying a non-member -> 422', r.status === 422, brief(r));
r = await o.req('POST', `/boards/${B.id}/flows`, {name: 'F', trigger: {kind: 'card_moved', laneId: B.lanes[1]}, actions: [{type: 'move', laneId: B.lanes[1]}]}); expect('self-looping flow refused (422)', r.status === 422, brief(r));
r = await o.req('POST', `/boards/${B.id}/flows`, {name: 'Label new', trigger: {kind: 'card_created', laneId: B.lanes[0]}, actions: [{type: 'add_label', labelId: label}, {type: 'comment', body: 'Welcome'}]}); expect('owner creates a flow', r.status === 201, brief(r));
const before = Number(sql(`select coalesce(sum(runs),0) from flow_run_counts where workspace_id=${ws}`) || 0);
r = await m.req('POST', `/lanes/${B.lanes[0]}/cards`, {title: 'flowed'}); const fc = r.json.items[0].id;
await new Promise(s => setTimeout(s, 800));
r = await m.req('GET', `/cards/${fc}/detail`);
expect('flow ran: label added and comment posted', JSON.stringify(r.json).includes('"Auto"') && Number(sql(`select count(*) from comments where card_id=${fc}`)) === 1, `labels=${JSON.stringify(r.json?.card?.labels ?? r.json?.labels)} comments=${sql(`select count(*) from comments where card_id=${fc}`)}`);
const after = Number(sql(`select coalesce(sum(runs),0) from flow_run_counts where workspace_id=${ws}`) || 0);
expect('flow run counted against the monthly quota', after === before + 1, `before=${before} after=${after}`);
done();
