// Timing of POST /auth/register for an existing vs a new address (alternating, fresh IP each).
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const T = {exists: [], missing: []}; const rnd = Math.floor(Math.random() * 200);
for (let i = 0; i < 12; i++) for (const [k, e] of [['exists', 'sec2-a@audit.example.com'], ['missing', `sec2-new${Date.now()}${i}@audit.example.com`]]) {
  const c = new Client(); await c.req('GET', '/auth/csrf');
  const t = performance.now();
  const r = await c.req('POST', '/auth/register', {email: e, password: 'Another-Strong-Pass-99!', name: 'X'}, {headers: {'cf-connecting-ip': `10.83.${rnd}.${i * 2 + (k === 'exists' ? 0 : 1)}`}});
  T[k].push(Math.round(performance.now() - t)); if (r.status !== 202) console.log(k, r.status);
}
const med = a => [...a].sort((x, y) => x - y)[a.length >> 1];
console.log('exists', T.exists.join(','), 'median', med(T.exists));
console.log('missing', T.missing.join(','), 'median', med(T.missing));
