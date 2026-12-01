import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const c = await new Client().signIn('map-del2@audit.example.com');
const ws = await c.req('POST', '/workspaces', {name: 'Map del WS'});
console.log('ws', ws.status, JSON.stringify(ws.json).slice(0,200));
const wid = ws.json?.workspace?.id ?? ws.json?.id;
const b = await c.req('POST', `/workspaces/${wid}/boards`, {name: 'B1'});
console.log('board', b.status, JSON.stringify(b.json).slice(0,300));
const lane = b.json?.board?.lanes?.[0]?.id ?? b.json?.lanes?.[0]?.id;
const L = await c.req("POST", `/boards/${b.json.board.id}/lanes`, {name: "L"}); console.log("lane", L.status, L.text.slice(0,120)); const lane2 = L.json?.lane?.id; if (lane2) { const lane = lane2; const k = await c.req('POST', `/lanes/${lane}/cards`, {titles: ['x']}); console.log("card", k.status, k.text.slice(0,120)); }
const pre = await c.req('GET', '/account/delete-preflight'); console.log('preflight', pre.status, JSON.stringify(pre.json?.blockers?.map(b=>b.reason)));
const d = await c.req('POST', '/auth/delete-account', {password: 'Audit-Only-2026!x', confirm: 'DELETE'});
console.log('delete', d.status, d.text.slice(0,300));
