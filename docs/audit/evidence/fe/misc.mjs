// Palette, bell panel, chat send + failed send, board load error, deleted card id, control heights, delete-account dialog.
import {launch, context, watch, BASE, signedContext, shot, axe} from './lib.mjs';
const b = await launch(); const ctx = await signedContext(b, 'fe-alice'); const p = await ctx.newPage(); const log = watch(p); const out = {};
const step = async (k, f) => { try { out[k] = await f(); } catch (e) { out[k] = 'ERR ' + String(e).slice(0, 200); } };
const heights = () => p.evaluate(() => [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=color]), select, .select-trigger, .picker-trigger, textarea.input, .input')].filter(e => e.getBoundingClientRect().height).map(e => `${e.tagName}.${(e.className || '').toString().split(' ')[0]}#${e.id}:${Math.round(e.getBoundingClientRect().height)}`));
await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(3500);
await step('palette', async () => { await p.keyboard.press('Control+k'); await p.waitForTimeout(800); const r = await p.evaluate(() => ({dialog: !!document.querySelector('dialog[open]'), focused: document.activeElement?.getAttribute('role') + ' ' + document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label')})); await p.keyboard.type('release'); await p.waitForTimeout(1200); r.options = await p.evaluate(() => [...document.querySelectorAll('[role=option]')].map(o => o.textContent.trim().slice(0, 40)).slice(0, 5)); r.axe = (await axe(p)).map(a => [a.id, a.n, a.nodes[0]]); await p.keyboard.press('Escape'); await p.waitForTimeout(300); r.escFocus = await p.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName); return r; });
await step('shortcuts?', async () => { await p.locator('body').click({position: {x: 700, y: 700}}); await p.keyboard.press('Shift+/'); await p.waitForTimeout(600); const r = await p.evaluate(() => document.querySelector('dialog[open]')?.textContent.slice(0, 120)); await p.keyboard.press('Escape'); return r; });
await step('bell', async () => { await p.getByRole('button', {name: /Notifications/}).click(); await p.waitForTimeout(1200); const r = await p.evaluate(() => { const d = document.querySelector('[role=dialog]:not(dialog), dialog[open], .lf-bell-panel'); return {text: d?.textContent.slice(0, 200), role: d?.getAttribute('role'), focused: document.activeElement?.tagName + ' ' + (document.activeElement?.textContent || '').slice(0, 30)}; }); r.axe = (await axe(p)).filter(a => !['link-name', 'button-name'].includes(a.id)).map(a => [a.id, a.n, a.nodes[0]]); await p.keyboard.press('Escape'); await p.waitForTimeout(300); r.escFocus = await p.evaluate(() => document.activeElement?.getAttribute('aria-label')); return r; });
await step('cardPanelHeights', async () => { await p.goto(BASE + '/app/b/6/c/24'); await p.waitForTimeout(3500); return heights(); });
await step('deletedCard', async () => { await p.goto(BASE + '/app/b/6/c/999999'); await p.waitForTimeout(3500); return (await p.locator('dialog[open], main').first().innerText()).slice(0, 200); });
await step('boardError', async () => { await p.route('**/site-api/boards/6', r => r.fulfill({status: 500, body: '{"error":"server_error"}', contentType: 'application/json'})); await p.goto(BASE + '/app/b/6'); await p.waitForTimeout(5000); const t = (await p.locator('main').innerText()).slice(0, 300); await shot(p, 'board-load-error', {clip: {x: 0, y: 0, width: 1440, height: 500}}); await p.unroute('**/site-api/boards/6'); return t; });
await step('chatSendFail', async () => {
  await p.goto(BASE + '/app/chat?c=21'); await p.waitForTimeout(4000);
  await p.route('**/site-api/conversations/*/messages', r => r.request().method() === 'POST' ? r.abort('failed') : r.continue());
  const box = p.locator('textarea').first(); await box.fill('A message that fails'); await p.keyboard.press('Enter'); await p.waitForTimeout(3000);
  const r = {ui: (await p.locator('main').innerText()).split('\n').slice(-12).join(' / ').slice(0, 400), boxValue: await box.inputValue()};
  await shot(p, 'chat-send-failed', {clip: {x: 0, y: 400, width: 1440, height: 500}});
  await p.unroute('**/site-api/conversations/*/messages');
  r.axe = (await axe(p)).filter(a => !['link-name', 'button-name'].includes(a.id)).map(a => [a.id, a.n, a.nodes[0]]);
  r.heights = await heights(); return r; });
await step('wsSettingsHeights', async () => { await p.goto(BASE + '/app/settings/workspace'); await p.waitForTimeout(3500); return heights(); });
await step('membersHeights', async () => { await p.goto(BASE + '/app/members'); await p.waitForTimeout(3500); return heights(); });
await step('deleteAccount', async () => {
  await p.goto(BASE + '/app/settings/account'); await p.waitForTimeout(3500);
  const btn = p.getByRole('button', {name: /Delete (my )?account/i}).first(); await btn.click(); await p.waitForTimeout(2000);
  const r = await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? {text: d.innerText.slice(0, 500), focused: document.activeElement?.tagName + ' ' + document.activeElement?.id, forms: [...d.querySelectorAll('form')].map(f => f.noValidate)} : 'no dialog'; });
  await shot(p, 'delete-account-preflight', {clip: {x: 300, y: 0, width: 900, height: 900}});
  const submit = p.locator('dialog[open] button[type=submit], dialog[open] .button-danger').last();
  if (await submit.count()) { await submit.click(); await p.waitForTimeout(800); r.emptySubmit = await p.evaluate(() => [...document.querySelectorAll('dialog[open] [aria-invalid=true]')].map(i => `${i.id} -> ${document.getElementById(i.getAttribute('aria-describedby') || 'x')?.textContent}`).concat(['focused ' + document.activeElement?.id])); }
  await p.keyboard.press('Escape'); return r; });
out.log = log; console.log(JSON.stringify(out, null, 1)); await b.close();
