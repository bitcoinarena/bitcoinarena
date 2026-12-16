#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TEST RUN KEEPS ITS TEMP FILES TO ITSELF (kanban #3071): about 250 arena-node test files make a folder with mkdtemp(tmpdir()) and leave it
// behind, a relay store of 200-500 MB among them, so a few full runs filled a 15 GB /tmp and the run after them broke on "disk quota
// exceeded". This runs node with the given arguments and TMPDIR set to a fresh folder of its own, and removes that folder when node ends -
// passed, failed or stopped - so every test's os.tmpdir() lands in it without each file cleaning up after itself.
//
//
// THE APPS ARE PLACED FIRST (kanban #3919): this tree tracks no app (kanban #575); a test that imports packages/nextblock, rock-paper-scissors,
// btc-updown or hello-world reads the copy tools/fetch-apps.mjs places at the pin of apps.lock.json. A tree that skipped that step (a fresh
// clone, an rsynced copy) ran 1214 of 7166 tests red on "Cannot find module packages/nextblock/...". So before node starts, every app whose
// folder is missing or carries another pin's .arena-app.json is placed by fetch-apps (an optional one this machine cannot read is skipped,
// as fetch-apps does); an app already at its pin costs one small file read. ARENA_TEST_APPS=0 skips the step (a machine without network).
//
//
//
// A FILE THAT OUTLIVES ITS TESTS ENDS THE RUN, NAMED (kanban #5132): node --test reports the files in order, so a test file whose process stays
// alive after its last test (a seat's server, poll loop or timer left open) holds back every later file's results, and CI shards ran to
// GitHub's 6 h limit while the stray seat kept logging - so the output never went quiet, only the results stopped. node's stdout passes through
// here, and when no result line (spec ✔ ✖ ﹣, tap ok / not ok) has come for STALL_MS - 15 min; the longest healthy gap in CI was 556 s, a
// CPU-bound test that ran past its 120 s timeout - the processes under node --test are listed with the test file each descends from, the
// oldest test file process (the one the report waits on) is killed with its descendants, the rest of the files report, and the run ends
// nonzero naming the file. Without /proc, node --test itself is stopped (it prints the files it was running). ARENA_TEST_STALL_MS is for the test.
//
//     node ../../tools/test-tmp.mjs --test --test-timeout=120000 test/*.test.js        (every package's `npm test`)
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** The apps of apps.lock.json not placed at their pin in this tree (an optional one this machine cannot read is asked for again each run). */
export function appsNotPlaced(root = ROOT) {
  const lock = JSON.parse(readFileSync(join(root, 'apps.lock.json'), 'utf8'));
  return Object.entries(lock.apps).filter(([, app]) => {
    try { return JSON.parse(readFileSync(join(root, app.copy, '.arena-app.json'), 'utf8')).commit !== app.commit; } catch { return true; }
  }).map(([name]) => name);
}
if (process.env.ARENA_TEST_APPS !== '0' && existsSync(join(ROOT, 'apps.lock.json'))) {
  const missing = appsNotPlaced();
  if (missing.length) execFileSync(process.execPath, [join(ROOT, 'tools/fetch-apps.mjs'), ...missing], { stdio: ['ignore', 2, 2] });
}

const dir = mkdtempSync(join(tmpdir(), 'arena-test-'));
const tidy = () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
// kanban #3919: and a node home of its own - on a machine that runs a real node (~/.arena-node/arena.conf with instance=4) every test read
// that node's instance and port offset, and 44 installer tests saw 'arena-node--4.service' where they expect 'arena-node.service'
const home = join(dir, 'arena-home');
const child = spawn(process.execPath, process.argv.slice(2), { stdio: ['inherit', 'pipe', 'inherit'], env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, ARENA_HOME: process.env.ARENA_HOME || home } });
// Ctrl-C reaches the child through the terminal; a signal sent to this process alone is passed on, and the folder goes once node ends
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('error', (e) => { tidy(); console.error(e.message); process.exit(1); });

const STALL_MS = Number(process.env.ARENA_TEST_STALL_MS) || 15 * 60_000;
const RESULT = /(^|\n)\s*(✔|✖|﹣|(not )?ok \d)/;
const stalled = [];
const watchdog = setTimeout(stall, STALL_MS).unref();
child.stdout.on('data', (chunk) => { if (RESULT.test(chunk)) watchdog.refresh(); });
child.stdout.pipe(process.stdout);

/** pid -> { ppid, start, args } of every process /proc shows, or null on a platform without it */
function processes() {
  let pids; try { pids = readdirSync('/proc').filter((p) => /^\d+$/.test(p)); } catch { return null; }
  const all = new Map();
  for (const pid of pids) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      all.set(Number(pid), { ppid: Number(f[1]), start: Number(f[19]), args: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean) });
    } catch { /* it ended while we looked */ }
  }
  return all;
}
function stall() {
  const all = processes();
  /** the test file process (a child of node --test) that pid descends from, or 0 */
  const fileOf = (pid) => { for (let p = pid; all.has(p); p = all.get(p).ppid) if (all.get(p).ppid === child.pid) return p; return 0; };
  const live = all ? [...all.keys()].filter(fileOf).map((pid) => ({ pid, top: fileOf(pid), ...all.get(pid) })) : [];
  console.error(`\ntest-tmp: NO TEST RESULT FOR ${STALL_MS / 1000} s - the processes under node --test (pid, test file, command):`);
  for (const p of live) console.error(`  ${p.pid}  ${all.get(p.top).args.at(-1)}  ${p.args.filter((a) => !a.startsWith('--')).join(' ').slice(0, 160)}`);
  const top = live.filter((p) => p.pid === p.top).sort((a, b) => a.start - b.start)[0];
  if (!top) {
    console.error(all ? '  (none)' : '  (no /proc here to list them)');
    child.kill(stalled.includes('node --test itself') ? 'SIGKILL' : 'SIGTERM');
    stalled.push('node --test itself');
    watchdog.refresh();
    return;
  }
  const file = top.args.at(-1);
  stalled.push(file);
  for (const p of live) if (p.top === top.pid) try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ }
  console.error(`test-tmp: ${file} stayed alive after its last result - killed it and its descendants, the other files report on\n`);
  watchdog.refresh();
}

child.on('exit', (code, signal) => {
  const end = () => {
    tidy();
    if (stalled.length) console.error(`test-tmp: FAILED - the run stalled on ${stalled.join(', ')}: a test file stayed alive after its last test (kanban #5132)`);
    process.exit(stalled.length ? 1 : code ?? (signal ? 1 : 0));
  };
  // what node wrote is passed on first; a process that outlived node and still holds its stdout gets 5 s
  if (child.stdout.readableEnded) end(); else { child.stdout.once('end', end); setTimeout(end, 5000).unref(); }
});
