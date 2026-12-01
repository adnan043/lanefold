// MAP: does POST+GET /boards/:id/access-request tell a stranger whether a board id exists?
// Run: node access-request-oracle.mjs  (S tools path via env TOOLS, default the audit scratch tools)
const TOOLS = process.env.TOOLS || '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools';
const {Client} = await import(`${TOOLS}/client.mjs`);
const owner = await new Client().signIn('map-a-owner@audit.example.com');
const stranger = await new Client().signIn('map-a-stranger@audit.example.com');
const ws = (await owner.ok('POST', '/workspaces', {name: 'Map A oracle'})).workspace;
const board = (await owner.ok('POST', `/workspaces/${ws.id}/boards`, {name: 'Secret', visibility: 'private'})).board;
const missing = 2_000_000_000;
for (const id of [board.id, missing]) {
  const before = await stranger.req('GET', `/boards/${id}/access-request`);
  const post = await stranger.req('POST', `/boards/${id}/access-request`);
  const after = await stranger.req('GET', `/boards/${id}/access-request`);
  console.log(id === missing ? 'missing board' : 'real board   ', 'GET before:', before.json?.status, '| POST:', post.status, post.json?.status, '| GET after:', after.json?.status);
}
