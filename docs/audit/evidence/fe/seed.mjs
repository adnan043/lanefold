// Seed realistic content for the FE audit on the functional server (http://localhost:4399).
// Run: node docs/audit/evidence/fe/seed.mjs  (users fe-alice..fe-eve made with mkuser.mjs first)
const S = process.env.S || '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const D = '@audit.example.com';
const alice = await new Client().signIn('fe-alice' + D);
const others = {};
for (const n of ['bob', 'cara', 'dan']) others[n] = await new Client().signIn(`fe-${n}${D}`);
const mine = (await alice.ok('GET', '/workspaces')).items;
const ws = (mine.find(w => w.name === 'FE Audit Co') || (await alice.ok('POST', '/workspaces', {name: 'FE Audit Co'})).workspace).id;
const roles = {bob: 'admin', cara: 'member', dan: 'viewer'};
const ids = {};
for (const [n, c] of Object.entries(others)) {
  const {token} = await alice.ok('POST', `/workspaces/${ws}/join-links`, {role: roles[n], expiresInDays: 1, maxUses: 1});
  await c.req('POST', '/invites/accept', {token});
  ids[n] = (await c.ok('GET', '/auth/me')).user?.id ?? (await c.ok('GET', '/auth/me')).id;
}
const existing = (await alice.ok('GET', `/workspaces/${ws}/boards`));
console.log('existing boards', JSON.stringify(existing).slice(0, 300));
const {board} = await alice.ok('POST', `/workspaces/${ws}/boards`, {name: 'Product launch', lanes: ['Backlog', 'Doing', 'Review', 'Done']});
const b2 = (await alice.ok('POST', `/workspaces/${ws}/boards`, {name: 'Marketing site', lanes: ['Ideas', 'Writing']})).board;
const full = await alice.ok('GET', `/boards/${board.id}`);
const lanes = (full.lanes || full.board?.lanes);
const labels = [];
for (const [name, colorHex] of [['Bug', '#d64545'], ['Design', '#7c5cd6'], ['Backend', '#2f855a'], ['Urgent', '#f6c343']])
  labels.push((await alice.ok('POST', `/boards/${board.id}/labels`, {name, colorHex})).label);
const titles = [['Write release notes', 'Fix login redirect on Safari', 'Pricing page copy', 'Accessibility pass on forms'], ['Ship onboarding v2', 'Board export to CSV'], ['Chat reactions'], ['Set up monitoring']];
const cards = [];
for (let i = 0; i < lanes.length; i++) {
  const r = await alice.ok('POST', `/lanes/${lanes[i].id}/cards`, {titles: titles[i]});
  cards.push(...r.items);
}
const today = new Date(); const iso = d => d.toISOString().slice(0, 10);
const yest = new Date(Date.now() - 86400e3), tom = new Date(Date.now() + 86400e3);
const c0 = cards[0].id, c1 = cards[1].id;
await alice.ok('PATCH', `/cards/${c0}/details`, {descriptionMd: 'Collect the **changes** from:\n\n- onboarding\n- chat\n\nSee #2.', dueDate: iso(yest), priority: 'high'});
await alice.ok('PATCH', `/cards/${c1}/details`, {dueDate: iso(today), dueAt: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 23, 30)).toISOString()});
await alice.ok('PATCH', `/cards/${cards[2].id}/details`, {dueDate: iso(tom)});
for (const [ci, li] of [[0, 0], [0, 3], [1, 0], [2, 1], [4, 2]]) await alice.ok('PUT', `/cards/${cards[ci].id}/labels/${labels[li].id}`);
await alice.ok('PUT', `/cards/${c0}/members/${ids.bob}`);
const {checklist} = await alice.ok('POST', `/cards/${c0}/checklists`, {title: 'Steps'});
for (const t of ['Draft', 'Review', 'Publish']) await alice.ok('POST', `/checklists/${checklist.id}/items`, {text: t});
await alice.ok('POST', `/cards/${c0}/comments`, {body: 'Looks good @Bob Builder, can you check?', mentions: [ids.bob]});
await others.bob.ok('POST', `/cards/${c0}/comments`, {body: 'On it.', mentions: []});
await alice.ok('POST', `/cards/${c0}/attachments/link`, {url: 'https://example.com/spec', name: 'Spec'}).catch(e => console.log('link att', e.message));
const conv = await alice.ok('POST', `/boards/${board.id}/conversation`);
const convId = conv.conversation?.id ?? conv.id;
for (const t of ['Morning team!', 'Launch is on Friday.', 'Who takes the release notes?']) await alice.ok('POST', `/conversations/${convId}/messages`, {body: t, clientId: crypto.randomUUID()}).catch(e => console.log('msg', e.message));
await others.bob.ok('POST', `/conversations/${convId}/messages`, {body: 'I will, @Alice', clientId: crypto.randomUUID()}).catch(e => console.log('msg', e.message));
const dm = await alice.ok('POST', `/workspaces/${ws}/conversations`, {kind: 'dm', userIds: [ids.cara]}).catch(e => console.log('dm', e.message));
const share = await alice.ok('POST', `/boards/${board.id}/share`, {}).catch(e => console.log('share', e.message));
console.log(JSON.stringify({ws, board: board.id, board2: b2.id, cards: cards.map(c => c.id), ids, convId, share}, null, 0));
