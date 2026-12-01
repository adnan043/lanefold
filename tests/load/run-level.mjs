#!/usr/bin/env node
// One load level against the LOCAL site: k6 + a machine monitor (stops k6 when this computer runs low) + the
// data-consistency check + a short report. (Was run-level.sh: the store refuses shell scripts.)
//
//   K6=/path/to/k6 node tests/load/run-level.mjs <hot|spread> <vus> [ramp] [hold]
//
// Stops k6 early when MemAvailable < MIN_FREE_MB (default 1000): the result is then marked ABORTED (machine),
// never reported as an app limit. Exits with k6's exit code (like the shell version, a run that went wrong in k6
// still writes its check and report first).
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {appendFileSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
process.chdir(ROOT);

const [SCENARIO, VUS, RAMP = '1m', HOLD = '3m'] = process.argv.slice(2);
if (!SCENARIO) fail('hot or spread');
if (!VUS) fail('number of users');
const K6 = process.env.K6 || 'k6';
const MIN_FREE_MB = Number(process.env.MIN_FREE_MB || 1000);
const NAME = `${SCENARIO}-${VUS}`;
const DIR = 'tests/load/results';
mkdirSync(DIR, {recursive: true});
const MON = `${DIR}/${NAME}.mon.csv`;
const SINCE = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');

function fail(message) {
  console.error(message);
  process.exit(1);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = path => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};
const meminfo = key => Math.trunc(Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(read('/proc/meminfo'))?.[1] ?? 0) / 1024);
const childrenOf = pid =>
  readdirSync('/proc')
    .filter(p => /^\d+$/.test(p))
    .filter(p => read(`/proc/${p}/stat`).replace(/^.*\) /, '').split(' ')[1] === String(pid))
    .map(Number);
const descendants = pid => childrenOf(pid).flatMap(c => [c, ...descendants(c)]);
const comm = pid => read(`/proc/${pid}/comm`).trim();
const cwd = pid => {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return '';
  }
};

// The site's own processes: this project's astro dev server and EVERY workerd under it (where requests run).
// Another project's dev server on this computer is left out.
const astros = readdirSync('/proc')
  .filter(p => /^\d+$/.test(p))
  .map(Number)
  .filter(p => /bin\/node .*node_modules\/astro\/bin\/astro/.test(read(`/proc/${p}/cmdline`).split('\0').join(' ')));
const sitePids = astros.filter(p => cwd(p) === ROOT).flatMap(p => [p, ...descendants(p).filter(d => comm(d) === 'workerd')]);
if (!sitePids.length) fail('No astro dev server of this project is running.');

const log = openSync(`${DIR}/${NAME}.k6.log`, 'w');
const k6 = spawn(K6, ['run', '--quiet', '-e', `SCENARIO=${SCENARIO}`, '-e', `VUS=${VUS}`, '-e', `RAMP=${RAMP}`, '-e', `HOLD=${HOLD}`, '-e', `OUT=${DIR}/${NAME}.json`, 'tests/load/app-user.js'], {
  stdio: ['ignore', log, log],
});
let k6rc = null;
const k6done = new Promise(resolve =>
  k6.on('exit', (code, signal) => {
    k6rc = code ?? (signal ? 128 : 1);
    resolve();
  })
);
k6.on('error', () => {
  k6rc = 127;
});

/** CURRENT CPU % and resident MB of `pids` (top, one 1 s sample; ps would give the lifetime average). */
function top(pids) {
  const out = spawnSync('top', ['-b', '-n1', '-d1', '-p', pids.join(',')], {encoding: 'utf8'}).stdout ?? '';
  let rss = 0;
  let cpu = 0;
  for (const line of out.split('\n').slice(7)) {
    const f = line.trim().split(/\s+/);
    if (!/^\d+$/.test(f[0] ?? '')) continue;
    const m = f[5] ?? '0';
    rss += m.endsWith('g') ? parseFloat(m) * 1048576 : m.endsWith('m') ? parseFloat(m) * 1024 : Number(m);
    cpu += Number(f[8] ?? 0);
  }
  return `${Math.trunc(rss / 1024)},${Math.round(cpu)}`;
}

writeFileSync(MON, 't,mem_avail_mb,swap_free_mb,load1,k6_rss_mb,k6_cpu,site_rss_mb,site_cpu\n');
let abort = '';
while (k6rc === null) {
  const av = meminfo('MemAvailable');
  const sw = meminfo('SwapFree');
  const l1 = read('/proc/loadavg').split(' ')[0];
  const k = k6.pid ? top([k6.pid]) : '0,0';
  const s = top(sitePids);
  appendFileSync(MON, `${Math.trunc(Date.now() / 1000)},${av},${sw},${l1},${k},${s}\n`);
  if (av < MIN_FREE_MB) {
    abort = `machine: MemAvailable ${av} MB, swap free ${sw} MB`;
    k6.kill('SIGINT');
    await Promise.race([k6done, sleep(5000)]);
    if (k6rc === null) k6.kill('SIGKILL');
    break;
  }
  await Promise.race([k6done, sleep(5000)]);
}
await k6done;

let sent = 0;
try {
  sent = JSON.parse(read(`${DIR}/${NAME}.json`)).metrics.chat_sent_ok?.values?.count ?? 0;
} catch {
  sent = 0;
}
const check = spawnSync('node', ['--env-file=.env', 'tests/load/check.mjs', '--since', SINCE, '--sent', String(sent)], {encoding: 'utf8'});
writeFileSync(`${DIR}/${NAME}.check.json`, check.stdout ?? '');
if (check.status) {
  process.stderr.write(check.stderr ?? '');
  process.exit(check.status);
}
execFileSync('node', ['tests/load/report.mjs', NAME, String(k6rc), abort], {stdio: 'inherit'});
