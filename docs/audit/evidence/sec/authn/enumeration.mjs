// Account enumeration: login / register / forgot / resend / code must answer the same for an existing and a missing email.
import {Client} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const exists = 'sec2-a@audit.example.com', missing = 'sec2-nobody-' + Date.now() + '@audit.example.com';
const strip = t => t.replace(/\d+/g, 'N');
async function probe(path, body, ipBase) {
  const out = [];
  for (const [label, email] of [['exists', exists], ['missing', missing]]) {
    const c = new Client(); await c.req('GET', '/auth/csrf');
    const times = []; let r;
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      r = await c.req('POST', path, body(email), {headers: {'cf-connecting-ip': `${ipBase}.${label === 'exists' ? 1 : 2}${i}`}});
      times.push(Math.round(performance.now() - t));
    }
    out.push(`${label}: ${r.status} ${strip(r.text).slice(0, 140)} ms=${times.join('/')}`);
  }
  console.log(path, '\n  ' + out.join('\n  '));
}
const rnd = Math.floor(Math.random() * 200);
await probe('/auth/login', e => ({email: e, password: 'Wrong-Password-123!'}), `10.78.${rnd}`);
await probe('/auth/register', e => ({email: e, password: 'Another-Strong-Pass-99!', name: 'X'}), `10.79.${rnd}`);
await probe('/auth/forgot-password', e => ({email: e}), `10.80.${rnd}`);
await probe('/auth/resend-verification', e => ({email: e}), `10.81.${rnd}`);
await probe('/auth/code', e => ({email: e}), `10.82.${rnd}`);
