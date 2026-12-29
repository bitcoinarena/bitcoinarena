#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// TEST FILES ONE BY ONE, AND NOTHING FINISHED IS LOST (kanban #7588): a long run in one call was cut at the caller's time limit, and what had
// run was run again. This runs each file through test-tmp on its own, writes its result to the state folder as soon as it ends, and on the
// next call goes on where it stopped.
//
//     node tools/run-tests.mjs <files, globs or - for stdin> [--state <dir>] [--each <seconds>] [--for <seconds>] [--jobs <n>] [--again]
//
// A file's folder, node flags and the steps before them (a bundle, a build) are those of the `npm test` line of the package it lies in.
// A result counts only for the state it was earned on: the commit, every changed or new file, the test file, where the links git ignores
// point, the apps' pins, node, NODE_OPTIONS and every ARENA_* variable. Not checked: ignored files, linked folders, git repositories inside this one, other variables, and a file changed and changed back while a test runs. --again runs the
// named files anew (give it once). --each stops a file that runs longer and keeps it as red. --for stops the whole call in time: the file
// it cuts is not kept, and runs last the next time. The state folder defaults to run-tests/ in the worktree's git folder.
// Exit: 0 every file green, 1 a file red, 2 nothing could be run, 3 files left (also when one is red), 4 none red and none left, but a file
// has a skipped or todo test: it is not complete, and the summary names each with its reason (kanban #7553).
import { readFileSync, writeFileSync, appendFileSync, openSync, closeSync, mkdirSync, lstatSync, statSync, readlinkSync, existsSync, globSync, realpathSync } from 'node:fs';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, dirname, resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, 300);
const errorLine = (text) => oneLine(String(text).split('\n').find((l) => /Error\b/.test(l)) ?? '');

/** This file is also the reporter each test run loads (--test-reporter): a JSON line for every failure, every skipped or todo test and
 *  group, and one for the counts. */
export default async function* report(events) {
  let said = '';
  for await (const { type, data } of events) {
    if (type === 'test:stderr') said ||= errorLine(data.message);
    const how = data.skip !== undefined && data.skip !== false ? 'skipped' : data.todo !== undefined && data.todo !== false ? 'todo' : null;
    if (how && (type === 'test:pass' || type === 'test:fail')) {
      const why = typeof data.skip === 'string' ? data.skip : data.todo;
      yield `${JSON.stringify({ how, name: oneLine(data.name), why: (typeof why === 'string' && oneLine(why)) || 'no reason given' })}\n`;
    } else if (type === 'test:fail' && !data.todo && data.details.error.failureType !== 'subtestsFailed') {
      const e = data.details.error, why = oneLine(e.cause?.message ?? e.cause ?? e.message);
      // a file that did not load says only "test failed": the error it printed says why
      yield `${JSON.stringify({ first: `${data.name}: ${why === 'test failed' && said ? said : why}` })}\n`;
    } else if (type === 'test:summary' && data.file === undefined) {
      const c = data.counts;
      yield `${JSON.stringify({ passed: c.passed, failed: c.failed + c.cancelled, skipped: c.skipped + c.todo })}\n`;
    }
  }
}

/** A file with a test that did not run or may fail: a skipped group counts no test, so the names are asked too. */
const incomplete = (r) => r.skipped > 0 || r.skips?.length > 0;

const jsonLines = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '').split('\n').flatMap((line) => {
  try { return line ? [JSON.parse(line)] : []; } catch { return []; }   // a line cut short by a kill is no result
});

/** Where a file runs and how: the nearest package above it with a test line; else its nearest package, else the worktree. */
function lineOf(file, root) {
  let nearest = null;
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      nearest ??= dir;
      const script = JSON.parse(readFileSync(pkg, 'utf8')).scripts?.test;
      if (script) {
        const steps = script.split('&&').map((s) => s.trim().split(/\s+/)), run = steps.pop();
        const flags = run.filter((word) => word.startsWith('--'));
        if (!flags.includes('--test') || ![run, ...steps].every((s) => s[0] === 'node')) throw new Error(`${pkg}: cannot read its test line: ${script}`);
        return { cwd: dir, before: steps.map((s) => s.slice(1)), flags };
      }
    }
    if (dir === root || dir === dirname(dir)) return { cwd: nearest ?? root, before: [], flags: ['--test', '--test-timeout=120000'] };
  }
}

function content(path) {
  try {
    const at = lstatSync(path);
    if (at.isFile()) return readFileSync(path);
    if (!at.isSymbolicLink()) return '';
    // where a link points, and the file behind it; a linked folder's content is not read
    const to = readlinkSync(path);
    return statSync(path).isFile() ? Buffer.concat([Buffer.from(`${to}\0`), readFileSync(path)]) : to;
  } catch { return ''; }   // deleted
}
const isLink = (path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
/** What outside the tree decides a run: the node, and the variables tests and code read. */
const environment = () => JSON.stringify([process.version, Object.entries(process.env).filter(([name]) => name === 'NODE_OPTIONS' || name.startsWith('ARENA_')).sort()]);
/** The state a result is earned on: the commit, every file that differs from it or is new, where the ignored links point, the apps' pins and
 *  the environment. The runner's own files are no change. */
function treeStamp(root, own) {
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const hash = createHash('sha256').update(git('rev-parse', 'HEAD')).update(environment());
  for (const entry of git('status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching').split('\0')) {
    const path = join(root, entry.slice(3));
    if (!entry || own(path) || (entry.startsWith('!!') && !isLink(path))) continue;
    hash.update(entry).update(content(path));
  }
  const lock = join(root, 'apps.lock.json');
  if (existsSync(lock)) for (const app of Object.values(JSON.parse(readFileSync(lock, 'utf8')).apps)) hash.update(content(join(root, app.copy, '.arena-app.json')));
  return hash.digest('hex');
}
const stampOf = (t, tree) => createHash('sha256').update(tree).update(content(t.path)).digest('hex');

function named(args) {
  const files = new Set();
  for (const arg of args.flatMap((a) => (a === '-' ? readFileSync(0, 'utf8').split(/\s+/).filter(Boolean) : [a]))) {
    const found = /[*?[{]/.test(arg) && !existsSync(arg) ? globSync(arg).sort() : existsSync(arg) ? [arg] : [];
    if (!found.length) throw new Error(`no such test file: ${arg}`);
    for (const f of found) files.add(realpathSync(resolve(f)));
  }
  return [...files];
}

function positive(name, value, otherwise) {
  if (value === undefined) return otherwise;
  if (!(Number(value) > 0)) throw new Error(`--${name} wants a number above 0, not ${value}`);
  return Number(value);
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { state: { type: 'string' }, each: { type: 'string' }, for: { type: 'string' }, jobs: { type: 'string' }, again: { type: 'boolean' } } });
  const each = positive('each', values.each, 0), jobs = Math.floor(positive('jobs', values.jobs, 1)) || 1;
  const forS = positive('for', values.for, 0), stopAt = forS ? Date.now() + forS * 1000 - Math.min(2000, forS * 100) : Infinity;
  const files = named(positionals);
  if (!files.length) throw new Error('name test files, globs, or - for a list on stdin');

  const gitOf = (dir, ...args) => resolve(dir, execFileSync('git', ['-C', dir, 'rev-parse', ...args], { encoding: 'utf8' }).trim());
  const tests = files.map((path) => {
    const root = gitOf(dirname(path), '--show-toplevel');
    return { path, root, key: relative(root, path), ...lineOf(path, root) };
  });
  let state = resolve(values.state ?? join(gitOf(process.cwd(), '--git-dir'), 'run-tests'));
  mkdirSync(state, { recursive: true });
  state = realpathSync(state);
  for (const { root } of tests) {
    const below = relative(state, root);
    if (below !== '..' && !below.startsWith(`..${sep}`) && !isAbsolute(below)) throw new Error(`--state ${state} holds the worktree ${root}: name a folder of its own`);
  }
  const logs = join(state, 'logs'), results = join(state, 'results.jsonl');
  mkdirSync(logs, { recursive: true });
  const own = (path) => path === results || path.startsWith(`${logs}${sep}`);
  const keep = (record) => appendFileSync(results, `${JSON.stringify(record)}\n`);
  // the packages' own steps first: they write files the tree's stamp covers
  for (const [step, cwd] of new Map(tests.flatMap((t) => t.before.map((args) => [`${t.cwd}\0${args.join(' ')}`, { cwd: t.cwd, args }])))) {
    const ran = spawnSync(process.execPath, cwd.args, { cwd: cwd.cwd, encoding: 'utf8', maxBuffer: 1 << 26 });
    if (ran.status !== 0) throw new Error(`${step.replace('\0', ': node ')} failed:\n${ran.stderr || ran.error?.message}`);
  }
  const roots = [...new Set(tests.map((t) => t.root))];
  const stampAll = () => new Map(roots.map((root) => [root, treeStamp(root, own)]));
  const before = stampAll();
  for (const t of tests) t.stamp = stampOf(t, before.get(t.root));

  if (values.again) for (const t of tests) keep({ file: t.path, forget: true });
  const last = new Map(), cut = new Set();
  for (const r of jsonLines(results)) {
    if (r.forget) last.delete(r.file);
    else if (r.cut) cut.add(r.file);
    else { last.set(r.file, r); cut.delete(r.file); }
  }
  const done = new Map();   // path -> the result that holds for this tree
  for (const t of tests) if (last.get(t.path)?.ran && last.get(t.path).stamp === t.stamp) done.set(t.path, last.get(t.path));
  const queue = tests.filter((t) => !done.has(t.path)).sort((a, b) => cut.has(a.path) - cut.has(b.path));
  console.log(`${tests.length} test file${tests.length > 1 ? 's' : ''}, ${done.size} finished before on this tree (--again runs them anew; not checked: ignored files, linked folders, git repositories inside this one, other variables); state: ${state}`);

  const running = new Set();
  const signal = (child, name) => { try { process.kill(-child.pid, name); } catch {} };
  const stop = (child, why) => {
    child.why ??= why;
    signal(child, 'SIGTERM');
    child.hard ??= setTimeout(() => signal(child, 'SIGKILL'), 2000);
  };
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(name, () => {
    for (const child of running) signal(child, 'SIGTERM');
    process.exit(130);
  });
  const deadline = stopAt < Infinity ? setTimeout(() => { for (const child of running) stop(child, 'cut'); }, stopAt - Date.now()) : null;

  async function run(t) {
    const log = join(logs, t.key.replaceAll(sep, '__'));
    const out = `${log}.report`, text = `${log}.log`;
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;   // a runner above us: node would report to it and not to ours
    writeFileSync(out, '');
    const fd = openSync(text, 'w'), began = Date.now();
    const child = spawn(process.execPath, [join(HERE, 'test-tmp.mjs'), ...t.flags, '--test-reporter=spec', '--test-reporter-destination=stdout',
      `--test-reporter=${import.meta.url}`, `--test-reporter-destination=${out}`, relative(t.cwd, t.path)], { cwd: t.cwd, env, detached: true, stdio: ['ignore', fd, fd] });
    closeSync(fd);
    running.add(child);
    const limit = each ? setTimeout(() => stop(child, 'each'), each * 1000) : null;
    const code = await new Promise((res) => { child.on('error', () => res(null)); child.on('exit', (c) => res(c)); });
    clearTimeout(limit);
    clearTimeout(child.hard);
    if (child.why) signal(child, 'SIGKILL');   // what of its group outlived it
    running.delete(child);
    if (child.why === 'cut') { keep({ file: t.path, cut: true }); return; }

    const lines = jsonLines(out), counts = lines.find((l) => l.passed !== undefined);
    const r = { file: t.path, ran: !!counts || child.why === 'each', passed: 0, failed: 0, skipped: 0, ...counts,
      seconds: Math.round((Date.now() - began) / 100) / 10, first: lines.find((l) => l.first)?.first ?? '', skips: lines.filter((l) => l.how), stamp: t.stamp };
    const printed = readFileSync(text, 'utf8');
    if (child.why === 'each') Object.assign(r, { failed: Math.max(1, r.failed), first: `stopped after ${each} s` });
    else if (!counts || (code !== 0 && !r.failed)) {
      r.failed = Math.max(1, r.failed);
      r.first ||= printed.split('\n').find((l) => l.startsWith('[hang-guard]')) || errorLine(printed) || `ended with ${code ?? 'a signal'}`;
    }
    if (stampOf(t, treeStamp(t.root, own)) !== t.stamp) return console.log(`--  ${t.key}: the tree changed while it ran, its result is not kept`);
    keep(r);
    done.set(t.path, r);
    console.log(`${r.failed ? 'RED' : incomplete(r) ? 'inc' : 'ok '} ${r.seconds} s  ${t.key}`);
  }

  let started = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const left = stopAt - Date.now();
      if (left <= 0) return;
      // one that last took longer than what is left would only be cut; the call's first file always gets its try
      if (started && (last.get(t.path)?.seconds ?? 0) * 1000 > left) continue;
      started++;
      await run(t);
    }
  }));
  clearTimeout(deadline);

  // asked once more: a result from before a change in this call is not of the tree that stands now
  const now = stampAll();
  const finished = tests.filter((t) => done.get(t.path)?.stamp === stampOf(t, now.get(t.root))), red = finished.filter((t) => done.get(t.path).failed);
  console.log('\npass  fail  skip       s  file');
  for (const t of finished) {
    const r = done.get(t.path);
    console.log(`${[r.passed, r.failed, r.skipped].map((n) => String(n).padStart(4)).join('  ')}  ${String(r.seconds).padStart(6)}  ${t.key}${r.failed ? `\n        first: ${r.first}` : ''}`);
  }
  const left = tests.length - finished.length, partial = finished.filter((t) => incomplete(done.get(t.path)));
  if (partial.length) console.log('\nskipped or todo, so not checked:');
  for (const t of partial) {
    const { skips } = done.get(t.path);
    // a result kept by a runner that did not keep the names
    if (!skips?.length) console.log(`  ${t.key}: names not kept (--again)`);
    for (const s of skips ?? []) console.log(`  ${t.key}: ${s.how}: ${s.name}: ${s.why}`);
  }
  const green = finished.filter((t) => !done.get(t.path).failed && !incomplete(done.get(t.path))).length;
  const not = partial.length ? `, ${partial.length} file${partial.length > 1 ? 's' : ''} not complete` : '';
  console.log(`${green} green, ${red.length} red, ${left} left${not}${red.length ? `; logs: ${logs}` : ''}`);
  if (left) console.log('call again with the same arguments for the files left');
  process.exitCode = left ? 3 : red.length ? 1 : partial.length ? 4 : 0;
}

// imported by node's test runner this is only the reporter above
if (existsSync(process.argv[1] ?? '') && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch((e) => { console.error(`run-tests: ${e.message}`); process.exitCode = 2; });
}
