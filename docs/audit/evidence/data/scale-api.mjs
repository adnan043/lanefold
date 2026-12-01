// Times heavy API paths on the attack server against the volume seeded by `seed-volume.mjs api`
// (dba-vol-0: owner of a workspace with board "big" = 20 lanes x 500 cards, 49 more boards, 30k messages, 20k notifications).
import {q, client, log, end} from './lib.mjs';
const [{id: board, workspace_id: ws}] = await q(`SELECT id, workspace_id FROM boards WHERE name='big' AND workspace_id IN (SELECT id FROM workspaces WHERE name LIKE 'vol ws %') ORDER BY id DESC LIMIT 1`);
const [{id: conv}] = await q(`SELECT id FROM conversations WHERE workspace_id=$1 AND kind='channel'`, [ws]);
const c = await client('dba-vol-0@audit.example.com');
const t = async (label, path, method = 'GET', body) => {
  const times = []; let r;
  for (let i = 0; i < 3; i++) { const s = performance.now(); r = await c.req(method, path, body); times.push(Math.round(performance.now() - s)); }
  log(`${label} | ${r.status} | ${r.text.length} bytes | ms ${times.join('/')}`);
  return r;
};
const open = await t('board open (20 lanes x 500)', `/boards/${board}`);
const rev = open.json?.rev ?? (await c.req('GET', `/boards/${board}/rev`)).json.rev;
await t('board rev', `/boards/${board}/rev`);
await t('changes, nothing new', `/boards/${board}/changes?since=${rev}`);
const ids = (await q(`SELECT id FROM cards WHERE board_id=$1 AND archived_at IS NULL ORDER BY id LIMIT 50`, [board])).map(r => r.id);
const s0 = performance.now();
const bulk = await c.req('POST', `/boards/${board}/cards/bulk`, {action: 'set_priority', priority: 'high', cardIds: ids});
log(`bulk 50 cards | ${bulk.status} | ms ${Math.round(performance.now() - s0)} ${bulk.status >= 300 ? bulk.text.slice(0, 120) : ''}`);
await t('changes after bulk 50', `/boards/${board}/changes?since=${rev}`);
await t('changes since 0 (truncated)', `/boards/${board}/changes?since=0`);
const lane = (await q(`SELECT id FROM lanes WHERE board_id=$1 ORDER BY position LIMIT 1`, [board]))[0].id;
await t('lane cards page', `/lanes/${lane}/cards`);
await t('export.json 10k cards', `/boards/${board}/export.json`);
await t('export.csv 10k cards', `/boards/${board}/export.csv`);
await t('search "invoice" (20k cards)', `/workspaces/${ws}/search?q=invoice`);
await t('search "zzqx" (no hit)', `/workspaces/${ws}/search?q=zzqx`);
await t('my-day (50 boards)', `/my-day`);
await t('chat pulse', `/chat/pulse`);
await t('messages newest page', `/conversations/${conv}/messages`);
await t('messages deep page', `/conversations/${conv}/messages?before=100`);
await t('notifications list', `/notifications`);
await t('notifications unread count', `/notifications/unread-count`);
await t('members list', `/workspaces/${ws}/members`);
await end();
