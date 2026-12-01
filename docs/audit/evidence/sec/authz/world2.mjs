// Adds to out/world.json: a real group chat (own + mem2 + mem3, not a-mem) and an Inbox board of a-mem2
// (no route creates Inbox boards at ba62768, so one board is turned into a-mem2's Inbox in SQL, as legacy data would be).
import fs from 'node:fs';
import {Client, db} from '../../api/lib.mjs';
const F = new URL('./out/world.json', import.meta.url).pathname; const W = JSON.parse(fs.readFileSync(F, 'utf8'));
const pg = await db();
const own = await new Client('own').signIn('sec-a-own@audit.example.com');
const m2 = await new Client('m2').signIn('sec-a-mem2@audit.example.com');
const g = await own.req('POST', `/workspaces/${W.wsA}/conversations`, {kind: 'group', name: 'secret group', userIds: [W.users['a-mem2'], W.users['a-mem3']]});
console.log('group', g.status); W.group = g.json?.conversation?.id;
W.groupMsg = (await own.req('POST', `/conversations/${W.group}/messages`, {body: 'group secret', clientId: `g2-${Date.now()}`})).json?.message?.id;
const b = await m2.req('POST', `/workspaces/${W.wsA}/boards`, {name: 'Inbox of mem2', lanes: ['Inbox']});
const id = b.json.board.id; await pg.query('update boards set inbox_of=$1 where id=$2', [W.users['a-mem2'], id]);
const lane = (await pg.query('select id from lanes where board_id=$1', [id])).rows[0].id;
const card = await m2.req('POST', `/lanes/${lane}/cards`, {title: 'mem2 private inbox todo'});
W.inbox = {ws: W.wsA, board: id, lane, lanes: [lane], card: card.json?.items?.[0]?.id};
W.inbox.cardNumber = (await pg.query('select number from cards where id=$1', [W.inbox.card])).rows[0]?.number;
W.inbox.comment = (await m2.req('POST', `/cards/${W.inbox.card}/comments`, {body: 'inbox comment'})).json?.comment?.id;
W.inbox.label = (await m2.req('POST', `/boards/${id}/labels`, {name: 'IL', colorHex: '#FF0000'})).json?.label?.id;
console.log(JSON.stringify({group: W.group, inbox: W.inbox}));
fs.writeFileSync(F, JSON.stringify(W, null, 1)); await pg.end();
