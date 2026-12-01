// Proves which board writes leave boards.rev unchanged (so the 5 s poll of other viewers never sees them).
// Run: S=<scratch>; cd $S/tools && AUDIT_DB=audit_live node --import $S/repo/tests/load/lib/ts-hook.mjs mkuser.mjs code-rev@audit.example.com "Code Rev"
//      node <this file>   (AUDIT_BASE defaults to http://localhost:4399)
const S = process.env.S;
const {Client} = await import(`${S}/tools/client.mjs`);
const a = await new Client().signIn(process.env.EMAIL || 'code-rev@audit.example.com');
const ws = await a.ok('POST', '/workspaces', {name: `Code rev ${Date.now()}`});
const wsId = ws.workspace?.id ?? ws.id;
const b = await a.ok('POST', `/workspaces/${wsId}/boards`, {name: 'Rev probe', visibility: 'workspace', lanes: ['Todo']});
const boardId = b.board?.id ?? b.id;
const open = await a.ok('GET', `/boards/${boardId}`);
const laneId = (open.lanes ?? open.board?.lanes)[0].id;
const made = await a.ok('POST', `/lanes/${laneId}/cards`, {titles: ['Probe card']});
const cardId = (made.cards ?? made.items)[0].id;
const com = await a.ok('POST', `/cards/${cardId}/comments`, {body: 'hello'});
const commentId = com.comment?.id ?? com.id;
const rev = async () => (await a.ok('GET', `/boards/${boardId}/rev`)).rev;
const step = async (label, method, path, body) => {
  const before = await rev();
  const r = await a.req(method, path, body);
  const after = await rev();
  const changes = await a.ok('GET', `/boards/${boardId}/changes?since=${before}`);
  console.log(`${label.padEnd(34)} ${method} ${path} -> ${r.status}; rev ${before} -> ${after}${before === after ? '  (NOT BUMPED)' : ''}; delta cards=${(changes.cards ?? []).length}`);
};
await step('control: card title edit', 'PATCH', `/cards/${cardId}`, {title: 'Probe card 2'});
await step('comment reaction add', 'PUT', `/comments/${commentId}/reactions`, {emoji: '👍'});
await step('comment reaction remove', 'DELETE', `/comments/${commentId}/reactions`, {emoji: '👍'});
await step('board stale-days', 'PUT', `/boards/${boardId}/stale-days`, {staleDays: 7});
await step('board sharing (selfJoin)', 'PATCH', `/boards/${boardId}/sharing`, {selfJoin: false});
