// Board: keyboard and mouse drag and drop, lane menu, card panel focus/Esc, filter, select/bulk bar.
import {launch, context, watch, BASE, S, shot, axe} from './lib.mjs';
const {Client} = await import(`${S}/tools/client.mjs`);
const api = await new Client().signIn('fe-alice@audit.example.com');
const laneOf = async title => { const r = await api.ok('GET', '/boards/6'); const lanes = r.lanes || r.board.lanes; for (const l of lanes) for (const c of (l.cards || [])) if (c.title === title) return l.name; return null; };
const b = await launch(); const ctx = await context(b, {storageState: `${S}/fe-state-fe-alice.json`}); const p = await ctx.newPage(); const log = watch(p);
const out = {};
await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(4000);
const live = () => p.evaluate(() => [...document.querySelectorAll('[id^=DndLiveRegion], [aria-live]')].map(e => e.textContent.trim()).filter(Boolean).join(' | ').slice(0, 300));
// 1. Keyboard DnD: focus card "Accessibility pass on forms" (Backlog) -> Space, ArrowRight, Space
const card = p.locator('li.lf-card', {hasText: 'Accessibility pass on forms'});
await card.focus();
out.cardFocusRing = await card.evaluate(e => { const cs = getComputedStyle(e); return {outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor, shadow: cs.boxShadow.slice(0, 80)}; });
out.cardDescribedBy = await card.evaluate(e => document.getElementById(e.getAttribute('aria-describedby'))?.textContent);
await p.keyboard.press('Space'); await p.waitForTimeout(300); out.kbPick = await live();
await p.keyboard.press('ArrowRight'); await p.waitForTimeout(400); out.kbMove = await live();
await p.keyboard.press('Space'); await p.waitForTimeout(1500); out.kbDrop = await live();
out.kbLaneAfter = await laneOf('Accessibility pass on forms');
out.kbFocusAfter = await p.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.className} ${document.activeElement?.textContent?.slice(0, 40)}`);
// ArrowDown within a lane
const c2 = p.locator('li.lf-card', {hasText: 'Write release notes'}); await c2.focus();
await p.keyboard.press('Space'); await p.waitForTimeout(300); await p.keyboard.press('ArrowDown'); await p.waitForTimeout(300); await p.keyboard.press('Space'); await p.waitForTimeout(1500);
out.kbDown = await live();
out.backlogOrder = (await api.ok('GET', '/boards/6')).lanes?.[0]?.cards?.map(c => c.title);
// Esc cancels
const c3 = p.locator('li.lf-card', {hasText: 'Chat reactions'}); await c3.focus();
await p.keyboard.press('Space'); await p.waitForTimeout(300); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(300); await p.keyboard.press('Escape'); await p.waitForTimeout(800);
out.kbCancel = await live(); out.kbCancelLane = await laneOf('Chat reactions');
// 2. Mouse DnD: "Set up monitoring" (Done) -> Review lane
const src = await p.locator('li.lf-card', {hasText: 'Set up monitoring'}).boundingBox();
const dst = await p.locator('section.lf-lane, .lf-lane', {hasText: 'Review'}).first().boundingBox();
await p.mouse.move(src.x + 40, src.y + 15); await p.mouse.down(); await p.mouse.move(src.x + 60, src.y + 25, {steps: 5});
await p.mouse.move(dst.x + 100, dst.y + 80, {steps: 20}); await p.waitForTimeout(200);
await shot(p, 'board-mouse-drag-midway', {clip: {x: 600, y: 120, width: 640, height: 300}});
await p.mouse.up(); await p.waitForTimeout(1500);
out.mouseLane = await laneOf('Set up monitoring');
// 3. Lane menu
const lm = p.getByRole('button', {name: 'Actions for lane Doing'});
await lm.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
out.laneMenu = await p.evaluate(() => { const m = document.querySelector('[role=menu]'); return m ? {items: [...m.querySelectorAll('[role=menuitem], [role=menuitemcheckbox], button')].map(i => i.textContent.trim()).slice(0, 20), focused: document.activeElement?.textContent?.trim()} : 'no role=menu'; });
await p.keyboard.press('ArrowDown'); await p.waitForTimeout(100); out.laneMenuArrow = await p.evaluate(() => document.activeElement?.textContent?.trim());
await p.keyboard.press('Escape'); await p.waitForTimeout(300);
out.laneMenuEscFocus = await p.evaluate(() => document.activeElement?.getAttribute('aria-label'));
// 4. Card panel open via keyboard + Esc focus return
const t = p.locator('button.lf-card-title', {hasText: 'Write release notes'});
await t.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(2500);
out.panel = await p.evaluate(() => { const d = document.querySelector('dialog[open], [role=dialog]'); return d ? {tag: d.tagName, modal: d.matches(':modal'), label: d.getAttribute('aria-label') || document.getElementById(d.getAttribute('aria-labelledby'))?.textContent, focused: `${document.activeElement?.tagName} ${document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.slice(0, 30)}`, url: location.pathname} : 'no dialog'; });
out.panelAxe = await axe(p);
await shot(p, 'card-panel-1440');
// Tab cycle inside panel: 60 tabs, all inside?
let escaped = 0; for (let i = 0; i < 60; i++) { await p.keyboard.press('Tab'); if (!(await p.evaluate(() => !!document.activeElement?.closest('dialog[open], [role=dialog]')))) escaped++; }
out.panelTabEscapes = escaped;
await p.keyboard.press('Escape'); await p.waitForTimeout(1200);
out.panelEsc = await p.evaluate(() => ({url: location.pathname, focused: `${document.activeElement?.tagName} ${document.activeElement?.textContent?.slice(0, 40)}`}));
// 5. Filter
console.error(JSON.stringify(out));
await p.getByRole('button', {name: 'Filter', exact: true}).click(); await p.waitForTimeout(800);
out.filter = await p.evaluate(() => { const d = document.querySelector('[role=dialog]:not([hidden]), dialog[open], .lf-filter-panel'); return d ? {role: d.getAttribute('role'), label: d.getAttribute('aria-label'), focused: document.activeElement?.tagName + ' ' + (document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.slice(0, 30)), text: d.textContent.slice(0, 200)} : 'none'; });
await shot(p, 'board-filter-open', {clip: {x: 0, y: 0, width: 1440, height: 900}});
out.filterAxe = await axe(p);
await p.keyboard.press('Escape'); await p.waitForTimeout(400);
out.filterEscFocus = await p.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 30));
// 6. Select mode + bulk bar
await p.getByRole('button', {name: 'Select', exact: true}).click(); await p.waitForTimeout(400);
await p.getByLabel('Select card Write release notes').check(); await p.getByLabel('Select card Pricing page copy').check(); await p.waitForTimeout(500);
out.bulk = await p.evaluate(() => { const bar = document.querySelector('[aria-label="Actions for the selected cards"]'); return bar ? {role: bar.getAttribute('role'), text: bar.textContent.trim().slice(0, 200), buttons: [...bar.querySelectorAll('button')].map(b => (b.getAttribute('aria-label') || b.textContent).trim())} : 'no bar'; });
await shot(p, 'board-bulk-bar', {clip: {x: 0, y: 500, width: 1440, height: 400}});
out.bulkAxe = await axe(p);
out.log = log;
console.log(JSON.stringify(out, null, 1));
await b.close();
