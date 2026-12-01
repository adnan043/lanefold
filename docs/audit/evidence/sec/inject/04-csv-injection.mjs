// SEC (inject slice): CSV formula injection through card titles/labels in GET /boards/:id/export.csv. Run after 01.
import fs from 'node:fs';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
const {Client} = await import(`${S}/tools/client.mjs`);
const fx = JSON.parse(fs.readFileSync(new URL('./fixture.json', import.meta.url), 'utf8'));
const a = await new Client().signIn('sec3-alice@audit.example.com');
const titles = ['=HYPERLINK("https://evil.example","x")', '+1+1', '-2+3', '@SUM(1)', '\t=1', ' =1+1', '＝1+1', '"=1"'];
let r = await a.req('POST', `/lanes/${fx.lane}/cards`, {titles}); console.log('add', r.status);
r = await a.req('POST', `/boards/${fx.board}/labels`, {name: '=cmd|"/c calc"!A0', colorHex: '#00AA00'}); console.log('label', r.status);
r = await a.req('GET', `/boards/${fx.board}/export.csv`); console.log('export', r.status, r.headers.get('content-disposition'));
for (const line of r.text.split('\r\n').filter(l => /HYPERLINK|1\+1|2\+3|SUM|=1|cmd/.test(l))) console.log(line.slice(0, 140));
