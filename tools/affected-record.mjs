#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHICH TEST FILE RUNS WHAT (kanban #7569): runs test files one process each under NODE_V8_COVERAGE and writes, per test file, the
// functions of this repository it ran, the source files it loaded and the files it read, in every process and worker it started. The record
// names the commit it was made at; affected-tests.mjs reads it. .github/workflows/test-map.yml makes it, in shards.
//
// Each file's result is kept in --dir as soon as it has run, and its raw coverage removed: a run that is stopped goes on where it was.
//
//     node tools/affected-record.mjs --dir <results> [--shard <k> <n>] [--jobs <n>] [--until <epoch s>] [--red] [test files]
//     node tools/affected-record.mjs --out map.json.gz --dir <results>
//     node tools/affected-record.mjs --out map.json.gz --merge part1.json.gz part2.json.gz ...
//
// --until starts no file after that time; --red runs again the files whose kept result is red or lost a process.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { SUITES, byEndOf, isJs, keyOfRange, outline, suiteOf } from './affected-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = new URL('./affected-record-hook.mjs', import.meta.url).href;
export const TIMEOUT_MS = 300_000;
/** Tests the recorder itself turns red: they assert the environment their children get, which recording changes. They run without it and
 *  every selection takes them. */
const UNRECORDABLE = new Set(['packages/arena-node/test/core-process-3557.test.js', 'packages/arena-node/test/prepub-K-15.test.js']);
const LISTS = ['fns', 'loaded', 'reads', 'dirs'];

export const testFiles = (root = ROOT) => SUITES.flatMap((s) => readdirSync(join(root, s.dir, 'test')).map((f) => `${s.dir}/test/${f}`).filter(suiteOf)).sort();

export const readMap = (file) => JSON.parse(gunzipSync(readFileSync(file)));
export const writeMap = (file, map) => writeFileSync(file, gzipSync(JSON.stringify(map), { level: 9 }));

/** { commit, tests: { path: { s, ok, lost, built, tree, fns, loaded, reads, dirs } } } with the lists as sets of strings <-> the file's form,
 *  where every string stands once in `names` and a list is indexes into it. */
export function pack(commit, tests) {
  const names = [], ids = new Map();
  const id = (n) => ids.get(n) ?? (ids.set(n, names.push(n) - 1), names.length - 1);
  const out = {};
  for (const [path, t] of Object.entries(tests)) {
    out[path] = { s: t.s, ok: t.ok, lost: t.lost, built: t.built, tree: t.tree, always: t.always, ...Object.fromEntries(LISTS.map((k) => [k, [...t[k]].map(id)])) };
  }
  return { format: 1, commit, names, tests: out };
}
export function unpack(map) {
  if (map.format !== 1) throw new Error(`a record of format ${map.format}, not 1`);
  const tests = {};
  for (const [path, t] of Object.entries(map.tests)) {
    // the time of a run that was stopped at the limit says nothing about how long the test takes
    tests[path] = { ...t, s: t.s >= TIMEOUT_MS / 1000 ? null : t.s, ...Object.fromEntries(LISTS.map((k) => [k, (t[k] ?? []).map((i) => map.names[i])])) };
  }
  return tests;
}

const outlines = new Map();
function outlineOf(path) {
  if (!outlines.has(path)) {
    let o = null;
    try { o = isJs(path) ? outline(readFileSync(join(ROOT, path), 'utf8')) : null; } catch {}
    outlines.set(path, o && { byEnd: byEndOf(o.fns) });
  }
  return outlines.get(path);
}

/** What the processes of one test file left behind: V8's coverage files and the hook's logs. */
export function collect(coverage, logs) {
  const fns = new Set(), loaded = new Set(), reads = new Set(), dirs = new Set(), covered = new Set();
  let built = false, tree = false, lost = 0;
  const prefix = pathToFileURL(ROOT + sep).href;
  for (const file of existsSync(coverage) ? readdirSync(coverage) : []) {
    const pid = /^coverage-(\d+)-.*\.json$/.exec(file)?.[1];
    if (!pid) continue;   // the page tests leave files of their own in V8's folder
    covered.add(pid);
    let json;
    try { json = JSON.parse(readFileSync(join(coverage, file), 'utf8')); } catch { lost++; continue; }
    for (const script of json.result) {
      if (!script.url.startsWith(prefix) || script.url.includes('/node_modules/')) continue;
      const path = relative(ROOT, fileURLToPath(script.url));
      if (path.startsWith('tools/affected-') || path === 'tools/test-tmp.mjs' || path === 'tools/test-keep-alive.mjs') continue;
      loaded.add(path);
      const source = outlineOf(path);
      if (!source) continue;
      for (const f of script.functions) {
        const [{ startOffset, endOffset, count }] = f.ranges;
        const key = count > 0 && keyOfRange(source.byEnd, startOffset, endOffset);
        if (key) fns.add(`${path}#${key}`);
      }
    }
  }
  for (const file of readdirSync(logs)) {
    if (!covered.has(file.replace('.log', ''))) lost++;
    for (const line of readFileSync(join(logs, file), 'utf8').split('\n')) {
      if (line === 'B') built = true;
      else if (line === 'T') tree = true;
      else if (line.slice(2).startsWith('.affected/')) continue;   // a temp folder of this run, when it lies in the tree
      else if (line.startsWith('R ')) reads.add(line.slice(2));
      else if (line.startsWith('D ')) dirs.add(line.slice(2));
    }
  }
  return { fns, loaded, reads, dirs, built, tree, lost };
}

/** Runs one test file as its package's `npm test` runs it, and returns its entry of the record. */
export async function recordOne(path) {
  const suite = suiteOf(path);
  if (!suite) throw new Error(`${path} is not a test file of a suite`);
  const work = mkdtempSync(join(tmpdir(), 'arena-record-'));
  const coverage = join(work, 'cov'), logs = join(work, 'log');
  mkdirSync(logs);
  // ARENA_CORE_PROCESS=plain: the same core code in an ordinary child, where coverage can be written (node's permission model and
  // bubblewrap allow no write). A test that asks for a sandbox by name still gets it.
  const always = UNRECORDABLE.has(path);
  const recording = { ARENA_CORE_PROCESS: process.env.ARENA_CORE_PROCESS ?? 'plain', NODE_V8_COVERAGE: coverage, ARENA_RECORD: logs, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${HOOK}`.trim() };
  // the test's temporary files go where this run's go: a run stopped at the limit cannot remove its own
  mkdirSync(join(work, 't'));
  const env = { ...process.env, ARENA_TEST_APPS: '0', TMPDIR: join(work, 't'), ...(always ? {} : recording) };
  delete env.NODE_TEST_CONTEXT;
  const started = Date.now();
  const child = spawn(process.execPath, [join(ROOT, 'tools/test-tmp.mjs'), ...suite.flags, '--test', '--test-timeout=120000', relative(suite.dir, path)],
    { cwd: join(ROOT, suite.dir), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (s) => { output = (output + s).slice(-20_000); });
  const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, TIMEOUT_MS);
  const code = await new Promise((done) => child.on('exit', done));
  clearTimeout(timer);
  // a process the test left behind still writes its coverage; after 3 s it is stopped
  const alive = () => { try { process.kill(-child.pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 30 && alive(); i++) await new Promise((r) => setTimeout(r, 100));
  if (alive()) try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  const entry = { s: Math.round((Date.now() - started) / 10) / 100, ok: code === 0, always, ...collect(coverage, logs) };
  if (entry.s >= TIMEOUT_MS / 1000) entry.s = null;
  rmSync(work, { recursive: true, force: true });
  child.stdout.destroy();
  child.stderr.destroy();
  return { entry, output };
}

const resultFile = (dir, path) => join(dir, `${createHash('sha1').update(path).digest('hex')}.json`);
/** The kept results of a folder: { path: entry }, every one made at this commit. */
function kept(dir, commit) {
  const tests = {};
  for (const file of existsSync(dir) ? readdirSync(dir) : []) {
    if (!file.endsWith('.json')) continue;
    const r = JSON.parse(readFileSync(join(dir, file), 'utf8'));
    if (r.commit !== commit) throw new Error(`${join(dir, file)} was made at ${r.commit}, this tree is at ${commit}`);
    tests[r.path] = r.entry;
  }
  return tests;
}

async function main(argv) {
  const value = (flag, n = 1) => { const i = argv.indexOf(flag); return i < 0 ? null : argv.splice(i, n + 1).slice(1); };
  const flag = (name) => value(name, 0) !== null;
  const out = value('--out')?.[0], dir = value('--dir')?.[0], shard = value('--shard', 2), red = flag('--red');
  const jobs = Number(value('--jobs')?.[0] ?? 1), until = Number(value('--until')?.[0] ?? Infinity);
  const merge = argv.indexOf('--merge');
  if (!(out && merge >= 0) && !dir) throw new Error('usage: affected-record.mjs --dir <results> [files] | --out <map> --dir <results> | --out <map> --merge <parts...>');
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (out) {
    const tests = merge < 0 ? kept(dir, commit) : {};
    for (const part of merge < 0 ? [] : argv.slice(merge + 1)) {
      const map = readMap(part);
      if (map.commit !== commit) throw new Error(`${part} was made at ${map.commit}, this tree is at ${commit}`);
      Object.assign(tests, unpack(map));
    }
    writeMap(out, pack(commit, tests));
    console.log(`${Object.keys(tests).length} of ${testFiles().length} test files in ${out}`);
    return;
  }
  mkdirSync(dir, { recursive: true });
  let files = argv.length ? argv.map((f) => relative(ROOT, join(process.cwd(), f))) : testFiles();
  if (shard) files = files.filter((_, i) => i % Number(shard[1]) === Number(shard[0]));
  const have = kept(dir, commit);
  files = files.filter((f) => !have[f] || (red && (!have[f].ok || have[f].lost)));
  let next = 0, done = 0;
  const started = Date.now();
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < files.length && Date.now() / 1000 < until) {
      const path = files[next++];
      // one file the recorder cannot read must not end the record: its entry says nothing was seen, so it always runs
      const { entry: t, output } = await recordOne(path).catch((e) => ({ entry: { s: 0, ok: false, lost: 1, built: false, tree: false, ...Object.fromEntries(LISTS.map((k) => [k, []])) }, output: String(e.stack) }));
      const file = resultFile(dir, path);
      if (!t.ok) writeFileSync(file.replace(/json$/, 'log'), output);
      writeFileSync(`${file}.part`, JSON.stringify({ commit, path, entry: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, LISTS.includes(k) ? [...v] : v])) }));
      renameSync(`${file}.part`, file);
      console.log(`${++done}/${files.length} ${t.ok ? 'ok ' : 'RED'} ${t.s}s ${t.fns.size ?? 0} functions${t.lost ? `, ${t.lost} processes without coverage` : ''} ${path}`);
    }
  }));
  console.log(`recorded ${done} of ${files.length} test files in ${Math.round((Date.now() - started) / 1000)} s`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main(process.argv.slice(2));
