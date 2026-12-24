// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Preloaded into every node process of a recording run only (affected-record.mjs, kanban #7569). V8 writes which functions ran, but only
// into a process that ends by itself and still has NODE_V8_COVERAGE; this keeps both true for the children and workers tests start, and
// notes what V8 cannot see: the repository files a process reads as data, and a bundler it starts.
import fs from 'node:fs';
import childProcess from 'node:child_process';
import workerThreads from 'node:worker_threads';
import { syncBuiltinESMExports } from 'node:module';
import v8 from 'node:v8';
import inspector from 'node:inspector';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = process.env.ARENA_RECORD, COVERAGE = process.env.NODE_V8_COVERAGE;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..') + sep;
const HOOK = `--import=${import.meta.url}`;
// set by the recorder's second pass: every process of the test then counts blocks, which costs a tight loop many times its time
const BLOCKS = !!process.env.ARENA_RECORD_BLOCKS;
const OWN = { NODE_V8_COVERAGE: COVERAGE, ARENA_RECORD: DIR, ...(BLOCKS && { ARENA_RECORD_BLOCKS: '1' }) };

if (DIR && COVERAGE) record();

function record() {
  // NODE_V8_COVERAGE counts every block, which keeps V8 from optimizing: a signing test ran 4 times as long. "Did it run at all" is all
  // the record needs, and V8 reports that nearly for free; the coverage files are written as before.
  try {
    const session = new inspector.Session();
    session.connect();
    session.post('Profiler.enable');
    session.post('Profiler.startPreciseCoverage', { callCount: false, detailed: BLOCKS });
  } catch { /* slower, and as true */ }

  const append = fs.appendFileSync, exists = fs.existsSync;
  const log = join(DIR, `${process.pid}.log`), seen = new Set();
  // the wrapper reads apps.lock.json on every run, which is not a read of the test's
  const quiet = basename(process.argv[1] ?? '') === 'test-tmp.mjs';
  const note = (line) => { if (!seen.has(line)) { seen.add(line); try { append(log, `${line}\n`); } catch {} } };
  const inRepo = (p) => {
    try {
      const path = resolve(p instanceof URL ? fileURLToPath(p) : String(p));
      return path.startsWith(ROOT) && !path.includes(`${sep}node_modules${sep}`) ? path.slice(ROOT.length) : null;
    } catch { return null; }
  };
  // node's module loader reads a source through the same functions: that is loading it, which V8's coverage already says, and not a test
  // reading its text. Only the nearest caller outside fs tells the two apart: a test's read at the top of its module has the loader too,
  // further down.
  const fromLoader = (wrapper) => {
    const trace = {}, limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 4;
    Error.captureStackTrace(trace, wrapper);
    // readFileSync opens through our own openSync: the hook's frames are no more the caller than fs's are
    const caller = String(trace.stack).split('\n').slice(1).find((l) => !/[ (](node:fs|node:internal\/fs\/)/.test(l) && !l.includes(import.meta.url));
    Error.stackTraceLimit = limit;
    return caller?.includes('node:internal/modules/') ?? false;
  };
  const read = (kind, p, wrapper) => {
    if (quiet || !(typeof p === 'string' || p instanceof URL || Buffer.isBuffer(p))) return;
    const path = inRepo(p);
    if (path !== null && !seen.has(`${kind} ${path}`) && !(wrapper && /\.[cm]?js$/.test(path) && fromLoader(wrapper))) note(`${kind} ${path}`);
  };
  const wrap = (obj, name, kind) => {
    const real = obj[name];
    if (typeof real !== 'function') return;
    const wrapped = function (p, ...rest) { read(kind, p, wrapped); return real.call(this, p, ...rest); };
    obj[name] = Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(real));
  };
  for (const name of ['readFileSync', 'readFile', 'openSync', 'open', 'createReadStream', 'copyFileSync', 'copyFile', 'cpSync', 'cp']) wrap(fs, name, 'R');
  for (const name of ['readdirSync', 'readdir', 'opendirSync', 'opendir']) wrap(fs, name, 'D');
  for (const name of ['readFile', 'open', 'copyFile', 'cp']) wrap(fs.promises, name, 'R');
  for (const name of ['readdir', 'opendir']) wrap(fs.promises, name, 'D');

  const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  // V8 names a coverage file by process, millisecond and thread: a second write within the same millisecond replaces the first
  const flushNow = () => { v8.takeCoverage(); pause(2); };

  // a signal ends a process without its coverage: write it first, then let the signal do what it did
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    const flush = () => {
      flushNow();
      if (process.listenerCount(signal) === 1) { process.removeListener(signal, flush); process.kill(process.pid, signal); }
    };
    if (workerThreads.isMainThread) process.on(signal, flush);
  }
  if (workerThreads.isMainThread) process.on('SIGUSR2', flushNow);

  const hooked = new Set();   // children that run this file, so SIGUSR2 makes them write instead of ending them
  const beforeKill = (pid, signal) => {
    if ((signal === 'SIGKILL' || signal === 9) && hooked.has(pid) && exists(join(DIR, `${pid}.log`))) {
      try { process.kill(pid, 'SIGUSR2'); pause(150); } catch {}
    }
  };

  // a child under node's permission model may read neither this file nor write its coverage: it is left exactly as the test made it
  const sandboxed = (args) => args.some((a) => /^--(experimental-)?permission$/.test(a));
  const withRecorder = (env) => {
    // a test of a recorder brings its own: two in one process would each wait for the other to let a signal end it
    if (env.ARENA_RECORD && env.ARENA_RECORD !== DIR) return env;
    const out = { ...env, ...OWN };
    if (!out.NODE_OPTIONS?.includes(HOOK)) out.NODE_OPTIONS = `${out.NODE_OPTIONS ?? ''} ${HOOK}`.trim();
    return out;
  };
  // programs that go looking for files where they are started
  const READERS = /^(git|sh|bash|dash|zsh|python3?|find|grep|rg|ls|tar|cp|du|npm|npx|make|xargs|rsync|zip|bwrap|systemd-run)$/;
  const inTree = (path) => `${path}${sep}`.startsWith(ROOT) && !`${path}${sep}`.startsWith(`${ROOT}.affected${sep}`);
  function seenChild(file, args, cwd) {
    const program = basename(String(file)), dir = cwd instanceof URL ? fileURLToPath(cwd) : String(cwd ?? process.cwd());
    const bundler = /esbuild/.test(program);
    if (bundler) note('B');
    // V8 and this file see nothing of what another program reads, or a node child under the permission model: one that is handed a path
    // into the tree, or that looks around and is started in it, marks the test. The run's own temporary folders, under .affected/, are
    // not the tree.
    const unseen = program === 'node' ? sandboxed(args) : !bundler;
    const where = program === 'git' && args[1] === '-C' ? resolve(dir, String(args[2])) : resolve(dir);
    const handed = args.slice(1).some((a) => typeof a === 'string' && a.replaceAll(`${ROOT}.affected`, '').includes(ROOT.slice(0, -1)));
    const ofTheTree = String(file).includes(sep) && inTree(resolve(dir, String(file)));
    if (unseen && (handed || ofTheTree || (READERS.test(program) && inTree(where)))) note('T');
    for (const a of args.slice(1)) {
      if (typeof a !== 'string' || a.startsWith('-')) continue;
      const path = resolve(dir, a);
      if (inRepo(path) && exists(path)) read('R', path);
    }
  }

  const { spawn, kill } = childProcess.ChildProcess.prototype;
  childProcess.ChildProcess.prototype.spawn = function (options) {
    seenChild(options.file, options.args, options.cwd);
    if (sandboxed(options.args)) return spawn.call(this, options);
    const env = Object.fromEntries((options.envPairs ?? []).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
    const result = spawn.call(this, { ...options, envPairs: Object.entries(withRecorder(env)).map(([k, v]) => `${k}=${v}`) });
    if (this.pid && /^node/.test(basename(options.file))) hooked.add(this.pid);
    return result;
  };
  childProcess.ChildProcess.prototype.kill = function (signal) { beforeKill(this.pid, signal ?? 'SIGTERM'); return kill.call(this, signal); };
  const processKill = process.kill;
  process.kill = function (pid, signal) { beforeKill(pid, signal ?? 'SIGTERM'); return processKill.call(this, pid, signal); };

  const spawnSync = childProcess.spawnSync;
  childProcess.spawnSync = function (file, args, options) {
    const list = Array.isArray(args) ? args : [];
    const opts = (Array.isArray(args) ? options : args) ?? {};
    seenChild(opts.shell ? 'sh' : file, [file, ...list], opts.cwd);
    return spawnSync.call(this, file, list, sandboxed(list) ? opts : { ...opts, env: withRecorder(opts.env ?? process.env) });
  };

  // execFileSync and execSync start their child without passing the spawnSync above
  const execFileSync = childProcess.execFileSync;
  childProcess.execFileSync = function (file, args, options) {
    const list = Array.isArray(args) ? args : [];
    const opts = (Array.isArray(args) ? options : args) ?? {};
    seenChild(opts.shell ? 'sh' : file, [file, ...list], opts.cwd);
    return execFileSync.call(this, file, list, sandboxed(list) ? opts : { ...opts, env: withRecorder(opts.env ?? process.env) });
  };
  const execSync = childProcess.execSync;
  childProcess.execSync = function (command, options = {}) {
    seenChild('sh', ['sh', '-c', command], options.cwd);
    return execSync.call(this, command, { ...options, env: withRecorder(options.env ?? process.env) });
  };

  const { Worker, SHARE_ENV } = workerThreads;
  workerThreads.Worker = class extends Worker {
    constructor(filename, options = {}) {
      const next = { ...options };
      // a worker given an environment of its own reads neither NODE_V8_COVERAGE nor NODE_OPTIONS from ours
      if (next.env && next.env !== SHARE_ENV) next.env = { ...next.env, ...OWN, NODE_OPTIONS: `${next.env.NODE_OPTIONS ?? ''} ${HOOK}`.trim() };
      if (next.execArgv) next.execArgv = [...next.execArgv, HOOK];
      super(filename, next);
    }
  };
  syncBuiltinESMExports();
  note('S');
}
