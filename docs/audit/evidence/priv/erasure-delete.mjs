// Step 2: the real deletion flow (preflight, then the managed POST /auth/delete-account). node erasure-delete.mjs <run>
import fs from 'node:fs';
const {Client, PASSWORD} = await import('/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs');
const ids = JSON.parse(fs.readFileSync(`./erasure-ids-${process.argv[2]}.json`, 'utf8'));
const d = await new Client().signIn(ids.DEL);
const pre = await d.req('GET', '/account/delete-preflight'); console.log('preflight', pre.status, pre.text.slice(0, 400));
const del = await d.req('POST', '/auth/delete-account', {password: PASSWORD, confirm: 'DELETE'}); console.log('delete', del.status, del.text.slice(0, 200));
const after = await d.req('GET', '/auth/me'); console.log('me after', after.status);
