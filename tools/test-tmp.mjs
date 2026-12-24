#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A TEST RUN KEEPS ITS TEMP FILES TO ITSELF (kanban #3071): about 250 arena-node test files make a folder with mkdtemp(tmpdir()) and leave it
// behind, a relay store of 200-500 MB among them, so a few full runs filled a 15 GB /tmp and the run after them broke on "disk quota
// exceeded". This runs node with the given arguments and TMPDIR set to a fresh folder of its own, and removes that folder when node ends -
// passed, failed or stopped - so every test's os.tmpdir() lands in it without each file cleaning up after itself.
//
// A KILLED RUN LEAVES ITS FOLDER BEHIND, so each run first removes up to 8 folders of runs that are gone. A run's folder names its pid
// namespace and then, by pid and start time, the wrapper and its node; it is removed only when none of those is alive. A folder without
// that record, of another user or namespace, or reached through a link is never touched. Linux only.
//
// THE APPS ARE PLACED FIRST (kanban #3919): this tree tracks no app (kanban #575); a test that imports packages/nextblock, rock-paper-scissors,
// btc-updown or hello-world reads the copy tools/fetch-apps.mjs places at the pin of apps.lock.json. A tree that skipped that step (a fresh
// clone, an rsynced copy) ran 1214 of 7166 tests red on "Cannot find module packages/nextblock/...". So before node starts, every app whose
// folder is missing or carries another pin's .arena-app.json is placed by fetch-apps with a deadline; an optional app this machine never
// cloned is skipped, as fetch-apps does (kanban #5180); an app already at its pin costs one small file read. ARENA_TEST_APPS=0 skips the step.
//
//     node ../../tools/test-tmp.mjs --test --test-timeout=120000 test/*.test.js        (every package's `npm test`)
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync, readlinkSync, lstatSync, appendFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, basename, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// kanban #5180: a fresh fetch of the apps takes ~15s; cap it at 60s so a stalled remote never hangs a test run
const rawTimeout = Number(process.env.ARENA_TEST_APPS_TIMEOUT_MS);
const FETCH_TIMEOUT_MS = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 60_000;
/** The apps of apps.lock.json not placed at their pin in this tree; an optional app with no checkout in .apps/ (not readable here) is left out. */
export function appsNotPlaced(root = ROOT) {
  const lock = JSON.parse(readFileSync(join(root, 'apps.lock.json'), 'utf8'));
  return Object.entries(lock.apps).filter(([name, app]) => {
    if (app.optional && !existsSync(join(root, '.apps', name, '.git'))) return false;
    try { return JSON.parse(readFileSync(join(root, app.copy, '.arena-app.json'), 'utf8')).commit !== app.commit; } catch { return true; }
  }).map(([name]) => name);
}
if (process.env.ARENA_TEST_APPS !== '0' && existsSync(join(ROOT, 'apps.lock.json'))) {
  const missing = appsNotPlaced();
  if (missing.length) {
    try {
      execFileSync(process.execPath, [join(ROOT, 'tools/fetch-apps.mjs'), ...missing], { stdio: ['ignore', 2, 2], timeout: FETCH_TIMEOUT_MS });
    } catch (e) {
      if (e?.code === 'ETIMEDOUT') {
        console.error(`test-tmp: timed out after ${FETCH_TIMEOUT_MS}ms fetching ${missing.join(', ')}; run tools/setup-worktree.sh or set ARENA_TEST_APPS=0`);
        process.exit(1);
      }
      throw e;
    }
  }
}

const PREFIX = 'arena-test-', RECORD = '.arena-runner';
const pidSpace = ownPidSpace();
sweep(tmpdir(), 8);
const dir = mkdtempSync(join(tmpdir(), PREFIX));
if (pidSpace) recordOwner(dir, process.pid, `${pidSpace}\n`);
const tidy = () => removeRun(dir);
// kanban #3919: and a node home of its own - on a machine that runs a real node (~/.arena-node/arena.conf with instance=4) every test read
// that node's instance and port offset, and 44 installer tests saw 'arena-node--4.service' where they expect 'arena-node.service'
const home = join(dir, 'arena-home');
const NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./test-keep-alive.mjs', import.meta.url)}`;
const child = spawn(process.execPath, process.argv.slice(2), { stdio: 'inherit', env: { ...process.env, NODE_OPTIONS, TMPDIR: dir, TMP: dir, TEMP: dir, ARENA_HOME: process.env.ARENA_HOME || home } });
if (pidSpace && child.pid) recordOwner(dir, child.pid);
// Ctrl-C reaches the child through the terminal; a signal sent to this process alone is passed on, and the folder goes once node ends
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig));
child.on('error', (e) => { tidy(); console.error(e.message); process.exit(1); });
// Run inside another node --test, every process here inherits its NODE_TEST_CONTEXT mark, so no child can be told for a test file (below).
const guard = existsSync('/proc/self/stat') && !process.env.NODE_TEST_CONTEXT ? hangGuard(child.pid) : null;
child.on('exit', async (code, signal) => {
  const stopped = await guard?.end() ?? [];
  tidy();
  if (stopped.length) say(`stopped ${stopped.length} hung test file${stopped.length > 1 ? 's' : ''}: ${stopped.join(' ')}`);
  process.exit(stopped.length ? code || 1 : code ?? (signal ? 1 : 0));
});

/** This process's pid namespace, or null where /proc does not speak of it (not Linux, or a namespace without a /proc of its own): then
 *  nothing is recorded and nothing swept. */
function ownPidSpace() {
  try { return readlinkSync('/proc/self') === String(process.pid) ? readlinkSync('/proc/self/ns/pid') : null; } catch { return null; }
}
function recordOwner(folder, pid, head = '') {
  try { appendFileSync(join(folder, RECORD), `${head}${pid} ${statOf(pid).start}\n`); } catch { /* a full disk: the folder is then left alone */ }
}
/** True unless the process that started then is surely gone: an unreadable /proc entry counts as alive. */
function alive(pid, start) {
  try { const p = statOf(pid); return p.start === start && p.state !== 'Z'; } catch (e) { return e.code !== 'ENOENT' && e.code !== 'ESRCH'; }
}
/** A run of this user and pid namespace, none of whose recorded processes is alive. lstat: a link is no run's folder and no run's record. */
function abandoned(folder) {
  const at = lstatSync(folder), record = join(folder, RECORD);
  if (!at.isDirectory() || at.uid !== process.getuid() || !lstatSync(record).isFile()) return false;
  // whole lines only: a record cut short names a start time that no process has
  const [, space, owners] = /^(pid:\[\d+\])\n((?:\d+ \d+\n)+)$/.exec(readFileSync(record, 'utf8')) ?? [];
  return space === pidSpace && !owners.trim().split('\n').some((line) => alive(...line.split(' ')));
}
function sweep(root, most) {
  if (!pidSpace) return;
  let names = [];
  try { names = readdirSync(root).filter((name) => name.startsWith(PREFIX)); } catch {}
  for (const name of names) {
    if (!most) return;
    try {
      if (!abandoned(join(root, name))) continue;
      removeRun(join(root, name));
      most--;
    } catch { /* no record, removed by another run, or not removable: never this run's failure */ }
  }
}
/** The record goes last: a removal cut short leaves a folder the next run still knows. */
function removeRun(folder) {
  const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) for (const name of readdirSync(folder)) if (name !== RECORD) remove(join(folder, name));
  remove(folder);
}

function say(line) { process.stderr.write(`[hang-guard] ${line}\n`); }
function seconds(name, otherwise) { const v = process.env[name]; return v && Number(v) >= 0 ? Number(v) : otherwise; }
/** A process's state, parent and start time (clock ticks since boot: a pid used again is another process). */
function statOf(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'), f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return { state: f[0], ppid: Number(f[1]), start: f[19] };
}
/** Every process, by pid. */
function processes() {
  const all = new Map();
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { all.set(Number(pid), statOf(pid)); } catch { /* it ended meanwhile */ }
  }
  return all;
}
function commandLine(pid) { try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { return []; } }
/** A process by its executable's base name only, and a test file by its path below the working directory (else its base name): argv can
 *  hold inline source, secrets or private paths, and CI logs are public. */
function program(pid) { try { return basename(readlinkSync(`/proc/${pid}/exe`)); } catch { return '?'; } }
function shown(file) { const r = relative(process.cwd(), resolve(file)); return r && !r.startsWith('..') && !isAbsolute(r) ? r : basename(file); }
/** The test file a child of the runner runs. node --test starts each test-file process with NODE_TEST_CONTEXT=child-v8 and a numeric
 *  NODE_TEST_WORKER_ID; without isolation (however it is set) the runner's children are the tests' own helpers, which carry no
 *  NODE_TEST_CONTEXT, and are never taken for a file. */
function testFile(pid) {
  let env = [];
  try { env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0'); } catch {}
  const marked = env.includes('NODE_TEST_CONTEXT=child-v8') && env.some((v) => /^NODE_TEST_WORKER_ID=\d+$/.test(v));
  const f = marked && commandLine(pid).findLast((a) => /\.test\.[cm]?js$/.test(a));
  return f ? shown(f) : null;
}
function listeningPorts(pid) {
  const sockets = new Set(), ports = [];
  try { for (const fd of readdirSync(`/proc/${pid}/fd`)) try { sockets.add(/^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]); } catch {} } catch {}
  for (const table of ['tcp', 'tcp6']) {
    try {
      for (const row of readFileSync(`/proc/${pid}/net/${table}`, 'utf8').trim().split('\n').slice(1)) {
        const c = row.trim().split(/\s+/);   // local_address is c[1] (hex ip:port), st c[3] (0A = LISTEN), inode c[9]
        if (c[3] === '0A' && sockets.has(c[9])) ports.push(parseInt(c[1].split(':')[1], 16));
      }
    } catch {}
  }
  return ports;
}

function hangGuard(runner) {
  const WARN_S = seconds('ARENA_TEST_FILE_WARN_S', 180), LIMIT_S = seconds('ARENA_TEST_FILE_LIMIT_S', 600);
  const REPORT_S = Math.max(1, Math.min(30, WARN_S)), TICK_S = Math.max(1, Math.min(5, WARN_S / 2, LIMIT_S ? LIMIT_S / 2 : 5));
  const files = new Map();   // the runner's children: pid -> { start, file (null: not a test file), seen (ms) }
  const stopped = [], stopping = [];
  let reported = Date.now();
  const timer = setInterval(() => {
    const all = processes(), now = Date.now(), report = now - reported >= REPORT_S * 1000;
    for (const [pid, p] of all) {
      if (p.ppid === runner && files.get(pid)?.start !== p.start) files.set(pid, { start: p.start, seen: now, file: testFile(pid) });
    }
    for (const [pid, f] of files) {
      const live = all.get(pid);
      if (live?.start !== f.start || live.state === 'Z') { files.delete(pid); continue; }   // gone, or ended and not yet reaped
      const ran = Math.round((now - f.seen) / 1000);
      if (!f.file) continue;
      if (LIMIT_S && ran >= LIMIT_S) { files.delete(pid); stop(pid, f.file, ran, all); } else if (report && ran >= WARN_S) say(`still running after ${ran} s: ${f.file}`);
    }
    if (report) reported = now;
  }, TICK_S * 1000);
  timer.unref();

  function stop(pid, file, ran, all) {
    stopped.push(file);
    say(`HUNG: ${file} ran ${ran} s, stopped`);
    const tree = [pid];
    for (let i = 0; i < tree.length; i++) for (const [p, q] of all) if (q.ppid === tree[i] && q.state !== 'Z') tree.push(p);
    const procs = tree.map((p) => ({ pid: p, start: all.get(p).start }));
    for (const p of procs) {
      const ports = listeningPorts(p.pid);
      say(`  pid ${p.pid}${ports.length ? ` listening on ${ports.join(', ')}` : ''}: ${program(p.pid)}`);
    }
    const signal = (sig) => { const now = processes(); for (const p of procs) if (now.get(p.pid)?.start === p.start && now.get(p.pid).state !== 'Z') try { process.kill(p.pid, sig); } catch {} };
    signal('SIGTERM');
    stopping.push(new Promise((resolve) => setTimeout(() => { signal('SIGKILL'); resolve(); }, 5000)));
  }
  return { async end() { clearInterval(timer); await Promise.all(stopping); return stopped; } };
}
