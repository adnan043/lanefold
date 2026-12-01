// Step 3: what the remaining member sees of the deleted person. node erasure-others-view.mjs <run>
import fs from 'node:fs';
const {Client} = await import('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs');
const ids = JSON.parse(fs.readFileSync(`./erasure-ids-${process.argv[2]}.json`, 'utf8'));
const o = await new Client().signIn(ids.OWNER);
for (const p of [`/cards/${ids.C}/comments`, `/conversations/${ids.DM}/messages`, `/workspaces/${ids.W}/conversations`, `/cards/${ids.C}/activity`, `/workspaces/${ids.W}/members`, `/workspaces/${ids.W}/invites`, `/boards/${ids.B}/export.json`, `/boards/${ids.B}/export.csv`, `/workspaces/${ids.W}/audit`]) {
  const r = await o.req('GET', p);
  const t = r.text;
  console.log(`\n${r.status} GET ${p}  len=${t.length}  mentionsDeletedEmail=${t.includes(ids.DEL)} mentionsName=${t.includes('Priv del')} hasVictimId=${new RegExp(`"(userId|authorId|senderId|actorId|createdBy|id)":${ids.delId}[,}]`).test(t)}`);
  console.log(t.slice(0, 700));
}
