// Keyboard drag and drop on a fresh board: A1 -> right lane; B1 down within lane. Compares the server's order.
import {launch, context, watch, BASE, S, signedContext} from './lib.mjs';
const {Client} = await import(`${S}/tools/client.mjs`);
const api = await new Client().signIn('fe-alice@audit.example.com');
const {board} = await api.ok('POST', '/workspaces/3/boards', {name: 'KBD ' + Date.now() % 100000, lanes: ['Left', 'Right']});
const full = await api.ok('GET', `/boards/${board.id}`); const lanes = full.lanes || full.board.lanes;
await api.ok('POST', `/lanes/${lanes[0].id}/cards`, {titles: ['A1', 'A2', 'A3']});
await api.ok('POST', `/lanes/${lanes[1].id}/cards`, {titles: ['B1', 'B2']});
const state = async () => { const r = await api.ok('GET', `/boards/${board.id}`); return (r.lanes || r.board.lanes).map(l => `${l.name}:[${(l.cards || []).map(c => c.title)}]`).join(' '); };
const b = await launch(); const ctx = await signedContext(b, 'fe-alice'); const p = await ctx.newPage(); const log = watch(p);
await p.goto(`${BASE}/app/b/${board.id}`); await p.waitForTimeout(4000);
const live = () => p.evaluate(() => [...document.querySelectorAll('[id^=DndLiveRegion]')].map(e => e.textContent.trim()).join(' | '));
const out = {start: await state()};
console.error(p.url(), (await p.locator('main').innerText().catch(()=>'')).slice(0,400));
await p.locator('li.lf-card', {hasText: 'A1'}).focus();
await p.keyboard.press('Space'); await p.waitForTimeout(400); out.pick = await live();
await p.keyboard.press('ArrowRight'); await p.waitForTimeout(500); out.right = await live();
await p.keyboard.press('Space'); await p.waitForTimeout(2000); out.drop = await live();
out.afterRight = await state();
await p.locator('li.lf-card', {hasText: 'B1'}).focus();
await p.keyboard.press('Space'); await p.waitForTimeout(400); await p.keyboard.press('ArrowDown'); await p.waitForTimeout(500); out.down = await live();
await p.keyboard.press('Space'); await p.waitForTimeout(2000);
out.afterDown = await state();
// Lane keyboard move: focus lane header grip
out.laneDraggable = await p.evaluate(() => [...document.querySelectorAll('[aria-roledescription]')].map(e => `${e.tagName}.${e.className.split(' ')[0]} ${e.getAttribute('aria-roledescription')}`).slice(0, 4));
out.log = log; out.board = board.id;
console.log(JSON.stringify(out, null, 1)); await b.close();
