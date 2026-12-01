// Helpers: read the latest dev-mail token/code for an address from the attack server log; run SQL on audit_attack.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
export const LOG = `${S}/repo2/.astro/dev.log`;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export function lastMail(to, kind) {
  const lines = fs.readFileSync(LOG, 'utf8').split('\n').filter(l => l.includes(`${kind} → ${to}`));
  const l = lines.at(-1) || '';
  return {token: l.match(/token=([A-Za-z0-9_-]{43})/)?.[1], code: l.match(/code: (\d{6})/)?.[1], raw: l ? '<found>' : '<none>'};
}
export const sql = q => execFileSync('docker', ['exec', 'lanefold-pg', 'psql', '-U', 'postgres', '-d', 'audit_attack', '-At', '-c', q], {encoding: 'utf8'}).trim();
