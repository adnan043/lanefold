#!/usr/bin/env node
// Runs the levels in order, never skipping one; stops at the first STOP condition (k6 aborted on a threshold,
// or this machine ran low). A missed target (FAIL) does not stop the ladder. (Was run-ladder.sh: the store
// refuses shell scripts.)
//   K6=… node tests/load/run-ladder.mjs <hot|spread> "10 25 50 100 250 500" [ramp] [hold]
import {spawn} from 'node:child_process';
import {appendFileSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('../..', import.meta.url)));
const [SCENARIO, LEVELS = '', RAMP = '1m', HOLD = '3m'] = process.argv.slice(2);
if (!SCENARIO || !LEVELS.trim()) {
  console.error('usage: node tests/load/run-ladder.mjs <hot|spread> "10 25 50" [ramp] [hold]');
  process.exit(1);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One level, its output shown and appended to the ladder's log (like `| tee -a`). */
const level = n =>
  new Promise(resolve => {
    const child = spawn(process.execPath, ['tests/load/run-level.mjs', SCENARIO, String(n), RAMP, HOLD], {stdio: ['ignore', 'pipe', 'inherit']});
    child.stdout.on('data', chunk => {
      process.stdout.write(chunk);
      appendFileSync(`tests/load/results/${SCENARIO}-ladder.md`, chunk);
    });
    child.on('exit', resolve);
  });

for (const n of LEVELS.trim().split(/\s+/)) {
  await level(n);
  let last = '';
  try {
    last = readFileSync('tests/load/results/summary.md', 'utf8').trimEnd().split('\n').at(-1) ?? '';
  } catch {
    last = '';
  }
  if (last.includes('| ABORTED |')) {
    console.log(`STOP: this computer ran low at ${n} users`);
    process.exit(2);
  }
  if (last.includes('| STOP |')) {
    console.log(`STOP: stop condition (p95 > 3 s or errors > 5 %) at ${n} users`);
    process.exit(3);
  }
  await sleep(20_000); // let the server settle between levels
}
