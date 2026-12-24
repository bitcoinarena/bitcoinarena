#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TEST FILES A CHANGE CAN AFFECT (kanban #7569), from a record of which test file runs what (affected-record.mjs). Prints them one per
// line; stderr says why each one. In doubt it takes more. ci.yml still runs everything: this is for the runs before it.
//
// HOW TO USE IT. It compares two commits, so commit first; <map> is the map.json.gz of a test-map artifact (gh run download).
//   after a change:            node tools/affected-tests.mjs <base> HEAD --map <map> --budget 5
//   before a pull request:     node tools/affected-tests.mjs <base> HEAD --map <map> --budget 15
//   for a pull request's run:  node tools/affected-tests.mjs <base> HEAD --map <map>      (the whole choice, the core set with it)
//   before a merge or release: node tools/affected-tests.mjs --all
// AN OLD RECORD is safe to use: what changed since it was made is followed and new test files run, so it chooses more, not less. Take the
// newest test-map run's when the choice has grown wide. A MISSING one (no --map, an unreadable file, a commit this clone lacks - fetch it)
// makes every test file the choice, and no budget applies; make a record with the test-map workflow (by hand, or a push to the branch it
// names).
//
// <base> <head> prints the selection, the likeliest to turn red first; --budget <minutes> keeps only the best that fit into that much
// serial test time, and stderr says how many it leaves out. --check [head] [--map <map>] prints the test files the record does not have.
//   --suite <name> keeps one suite's files (arena-node, arena-client, ...; perf: arena-node's speed guards, which arena-node then leaves
//   out, as in ci.yml), and --shard <k> <n> every n-th of what is left: a selection and the full set split the same way.
//   Every mode exits 1, naming them, when the tree holds a test file no suite runs.
//
// THE RULES. "Whole file" means every test file that loaded the file.
//  1. A test file the change touches runs. A test file at head that the record does not have runs.
//  2. A package.json, a lock file, the test wrapper or apps.lock.json: everything runs.
//  3. In a JavaScript file, compared by tokens (comments and layout change nothing):
//     - a changed or removed function: the tests that ran it. None ran it: those of the function around it, else the whole file.
//     - a new function counts as a change of the function around it; a new one nothing names (a table's entry, a method called by
//       the language): the whole file.
//     - a changed top-level value, class, import or export: every function and test that names it, here and in the files that import it.
//     - any other top-level code, a value made by a call, a new import of a module that does something when loaded: the whole file.
//  4. A file that is not JavaScript, or that cannot be read as such: the whole file. No test loaded or read it: the tests naming it.
//  5. A test that read the file runs (a test of source text, a page, a config), and one that listed a folder a file came into or left.
//  6. A change under the sources of a bundle: the freshness tests, every test that ran the bundler and every test that loaded or read a
//     built file (npm test builds the bundles before it runs).
//  7. A record entry from a run that was red, or in which a process left no coverage: it runs when a file it loaded or read changed.
//  8. A record made at another commit than base: the callers that changed since then are followed too, and test files changed since run.
//  9. A test that started another program over the tree (git, a shell, python, ...) runs on every change: what such a program reads is
//     not seen. A test the recorder cannot record runs on every change too, and a green entry that saw nothing counts as no entry.
// 10. The core set: the tests that in the least time run half of all recorded functions.
// 11. Where the record has the blocks of a changed function, the order counts for it only the tests that ran a changed block (or have no
//     blocks recorded), and stderr names a changed block that no test ran. The choice stays by function.
import { execFileSync } from 'node:child_process';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bareName, blocksOf, isJs, orphans, outline, suiteOf } from './affected-lib.mjs';
import { PERF_GUARDS } from '../packages/arena-node/test/perf-guards.mjs';
import { TIMEOUT_MS, readMap, unpack } from './affected-record.mjs';

const ENVIRONMENT = /^(packages\/[^/]+\/(package|package-lock)\.json|tools\/test-tmp\.mjs|tools\/test-keep-alive\.mjs|apps\.lock\.json)$/;
const BUNDLE_INPUT = /^(packages\/(arena-protocol|arena-client|arena-web)\/(src|tools|dist)\/|packages\/orange-pill-run\/client\/|apps\.lock\.json$|tools\/site-protocol\.mjs$)/;
export const FRESHNESS = [
  'packages/arena-client/test/bundle-fresh.test.js',
  'packages/arena-client/test/bundle-fresh-5075-5098.test.js',
  'packages/arena-node/test/owner-bundle-fresh.test.js',
  'packages/arena-web/test/dist-fresh.test.mjs',
  'packages/arena-web/test/site-protocol-5030.test.mjs',
];
const CORE_SHARE = 0.5;
const BUILT = /^packages\/[^/]+\/dist\//;
const SDK = 'arena-sdk/';

/** Whether a record's entry says anything about its test: a green run that saw nothing at all is a fault of the record, not a test that
 *  depends on nothing. */
const known = (e) => !!e && !(e.ok && !e.loaded.length && !e.reads.length && !e.dirs?.length && !e.tree && !e.built && !e.always);

/**
 * The repository as the rules need it. A unit test gives its own object of the same calls:
 * changes(from, to) -> [{ path, status: 'A' | 'M' | 'D' }], read(ref, path) -> text or null, files(ref) -> [path],
 * imports(ref) -> [[file, imported specifier]] of every relative or SDK import, naming(ref, word) -> the test files whose text holds the word,
 * and, to read many files in one go, load(ref, paths).
 */
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"]((?:\.\.?\/|arena-sdk\/)[^'"]*)['"]/g;
export const specifiers = (line) => [...line.matchAll(IMPORT)].map((m) => m[1]);

export function gitRepo(root) {
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: input === undefined ? 'utf8' : undefined, maxBuffer: 1 << 29, stdio: ['pipe', 'pipe', 'pipe'] });
  const blobs = new Map(), lists = new Map(), lines = new Map();
  const grep = (ref, how) => {
    try {
      return git(['grep', ...how, ref, '--', 'packages', 'tools']).split('\n').filter(Boolean);
    } catch (e) {
      if (e.status === 1) return [];   // nothing matched
      throw e;
    }
  };
  /** path -> object id at a commit: a file two commits share is read once. */
  const listed = (ref) => {
    if (!lists.has(ref)) {
      lists.set(ref, new Map(git(['ls-tree', '-r', '-z', ref]).split('\0').filter(Boolean)
        .map((l) => [l.slice(l.indexOf('\t') + 1), l.slice(0, l.indexOf('\t')).split(' ')[2]])));
    }
    return lists.get(ref);
  };
  function load(ref, paths) {
    const at = listed(ref);
    const want = [...new Set(paths.map((p) => at.get(p)))].filter((id) => id && !blobs.has(id));
    if (!want.length) return;
    const out = git(['cat-file', '--batch'], want.map((id) => `${id}\n`).join(''));
    let from = 0;
    for (const id of want) {
      const nl = out.indexOf(10, from), size = Number(/ blob (\d+)$/.exec(out.toString('utf8', from, nl))?.[1]);
      if (Number.isNaN(size)) { blobs.set(id, null); from = nl + 1; continue; }
      blobs.set(id, out.toString('utf8', nl + 1, nl + 1 + size));
      from = nl + size + 2;
    }
  }
  const read = (ref, path) => { load(ref, [path]); return blobs.get(listed(ref).get(path)) ?? null; };
  return {
    changes: (from, to) => git(['diff', '--name-status', '--no-renames', '-z', from, to]).split('\0').filter(Boolean)
      .reduce((all, x, i, parts) => (i % 2 ? all : [...all, { status: x[0], path: parts[i + 1] }]), []),
    load,
    read,
    files: (ref) => [...listed(ref).keys()],
    imports(ref) {
      if (!lines.has(ref)) {
        lines.set(ref, grep(ref, ['-I', '-E', '-e', `(from|import)[[:space:]]*\\(?[[:space:]]*['"](\\.\\.?/|arena-sdk/)`]).flatMap((l) => {
          const rest = l.slice(ref.length + 1), colon = rest.indexOf(':');
          return specifiers(rest.slice(colon + 1)).map((spec) => [rest.slice(0, colon), spec]);
        }));
      }
      return lines.get(ref);
    },
    naming(ref, word) {   // only test files are ever asked for
      const tests = [...listed(ref).keys()].filter(suiteOf);
      load(ref, tests);
      return tests.filter((t) => read(ref, t).includes(word));
    },
    exists(ref) { try { git(['cat-file', '-e', `${ref}^{commit}`]); return true; } catch { return false; } },
  };
}

const outlined = new Map();   // the same text is the same outline, at whatever commit
const outlineOnce = (text) => (outlined.has(text) ? outlined : outlined.set(text, outline(text))).get(text);

const blocked = new Map();   // text -> the blocks of each of its functions
const blocksOnce = (text) => blocked.get(text) ?? blocked.set(text, blocksOf(text, [...(outlineOnce(text)?.keys.keys() ?? [])])).get(text);

/** The outlines and imports of one commit, read once each. */
function tree(repo, ref) {
  const outlines = new Map(), importers = new Map();
  let files = null;
  const has = (path) => (files ??= new Set(repo.files(ref))).has(path);
  let sources = false;
  const of = (path) => {
    if (!sources) {   // the sources are walked from one to the next: one read of them all beats one a file
      sources = true;
      repo.load?.(ref, repo.files(ref).filter((p) => isJs(p) && /^(packages\/[^/]+\/src|tools)\//.test(p)));
    }
    if (!outlines.has(path)) {
      const text = isJs(path) ? repo.read(ref, path) : null;
      outlines.set(path, text === null ? null : outlineOnce(text));
    }
    return outlines.get(path);
  };
  const resolve = (from, spec) => {
    if (spec?.startsWith('.')) return posix.join(posix.dirname(from), spec);
    return spec?.startsWith(SDK) ? `packages/arena-sdk/src/${spec.slice(SDK.length)}.js` : null;   // the one package imported by name
  };
  let reverse = null;
  const whoImports = () => {
    if (!reverse) {
      reverse = new Map();
      for (const [file, spec] of repo.imports(ref)) {
        const target = resolve(file, spec);
        if (target !== file) reverse.get(target)?.add(file) ?? reverse.set(target, new Set([file]));
      }
    }
    return reverse;
  };
  /** Who imports `path`, and under which names: [{ file, bindings: [{ local, imported }], reexports }]. */
  const importersOf = (path) => {
    if (!importers.has(path)) {
      const out = [];
      const files = [...(whoImports().get(path) ?? [])].filter(isJs);
      repo.load?.(ref, files);
      for (const file of files) {
        const o = of(file);
        if (!o) continue;
        const bindings = [];
        let found = false, reexports = false;
        for (const s of o.top) {
          if (resolve(file, s.from) !== path) continue;
          found = true;
          if (s.kind === 'reexport') reexports = true;
          bindings.push(...s.imports);
        }
        if (o.dynamic.some((d) => resolve(file, d) === path)) { found = true; bindings.push({ local: '*', imported: '*' }); }
        if (found) out.push({ file, bindings, reexports });
      }
      importers.set(path, out);
    }
    return importers.get(path);
  };
  return { ref, of, has, resolve, importersOf, files: () => repo.files(ref) };
}

const parentKey = (key) => (key.includes('>') ? key.slice(0, key.lastIndexOf('>')) : '');
const exportsOf = (o) => new Set(o.top.flatMap((s) => s.exported));
const effectful = (o) => o.top.some((s) => s.kind === 'effect');
/** The names under which a file's `name` leaves it: itself, another one ("export { a as b }"), 'default'. */
function exportedAs(o, name) {
  const out = exportsOf(o).has(name) ? [name] : [];
  for (const s of o.top) {
    const i = s.names.indexOf(name);
    if (i < 0 || !s.exported.length) continue;
    out.push(s.kind === 'export' || s.kind === 'reexport' ? s.exported[i] : s.exported.includes('default') ? 'default' : name);
  }
  return out;
}

/**
 * What behaves differently at `to` than at `from`:
 * keys: Map "file#function" -> why; whole: Map file -> why (every test that loaded it); named: Map test file -> why (it names a changed value).
 */
export function analyse(repo, from, to) {
  const a = tree(repo, from), b = tree(repo, to);
  const changes = repo.changes(from, to);
  for (const ref of [from, to]) repo.load?.(ref, changes.map((c) => c.path).filter(isJs));
  const keys = new Map(), whole = new Map(), named = new Map(), spreadSeen = new Set(), names = new Set();
  const addKey = (path, key, why) => { if (!keys.has(`${path}#${key}`)) keys.set(`${path}#${key}`, why); };
  const addWhole = (path, why) => { if (!whole.has(path)) whole.set(path, why); };

  /** Everything that names `name` of `path`; answers whether anything did. */
  function spread(path, name, why) {
    const id = `${path}#${name}`;
    if (spreadSeen.has(id)) return true;
    spreadSeen.add(id);
    const side = b.has(path) ? b : a, o = side.of(path);
    if (!o) return false;
    let found = false;
    for (const [key, k] of o.keys) if (k.refs.has(name) && bareName(key) !== name) { found = true; addKey(path, key, why); }
    for (const s of o.top) {
      if (s.kind === 'import' || !s.refs.has(name) || s.names.includes(name)) continue;
      found = true;
      if (s.kind === 'value') for (const n of s.names) spread(path, n, why);
      else {
        addWhole(path, why);
        if (suiteOf(path)) named.set(path, why);
      }
    }
    const outward = new Set([o, a.of(path)].flatMap((x) => (x ? exportedAs(x, name) : [])));
    if (!outward.size) return found;
    for (const { file, bindings, reexports } of b.importersOf(path)) {
      const locals = new Set();
      for (const x of bindings) {
        if (outward.has(x.imported)) locals.add(x.local);
        else if (x.imported === '*') locals.add(name);
      }
      if (reexports) { locals.add(name); found = spread(file, name, why) || found; }
      for (const local of locals) found = spread(file, local, why) || found;
      const io = suiteOf(file) && b.of(file);
      if (io && [...locals].some((l) => io.top.some((s) => s.kind !== 'import' && s.refs.has(l)) || [...io.keys.values()].some((k) => k.refs.has(l)))) {
        named.set(file, why);
        found = true;
      }
    }
    return found;
  }

  for (const { path, status } of changes) {
    if (!isJs(path)) { addWhole(path, `${path} changed`); continue; }
    const before = status === 'A' ? null : a.of(path), after = status === 'D' ? null : b.of(path);
    if (status === 'A') continue;   // only a changed importer loads a new file
    if (status === 'D') {
      addWhole(path, `${path} deleted`);
      for (const { file } of b.importersOf(path)) addWhole(file, `${path}, which it imports, is deleted`);
      continue;
    }
    if (!before || !after) { addWhole(path, `${path} cannot be read as JavaScript`); continue; }

    const module = `module level of ${path}`;
    const count = (o) => o.top.reduce((m, s) => m.set(s.text, (m.get(s.text) ?? 0) + 1), new Map());
    const onlyIn = (o, other) => { const rest = count(other); return o.top.filter((s) => { const n = rest.get(s.text) ?? 0; rest.set(s.text, n - 1); return n <= 0; }); };
    const bindings = (o) => new Map(o.top.flatMap((s) => s.imports.map((x) => [x.local, `${x.imported} from ${s.from}`])));
    const sources = (o) => new Set(o.top.filter((s) => s.kind === 'import').map((s) => s.from));
    const was = bindings(before), now = bindings(after);
    for (const local of new Set([...was.keys(), ...now.keys()])) if (was.get(local) !== now.get(local)) (names.add(local), spread(path, local, `${local}, imported by ${path}, changed`));
    for (const [spec, o, tr] of [...[...sources(after)].filter((s) => !sources(before).has(s)).map((s) => [s, after, b]),
      ...[...sources(before)].filter((s) => !sources(after).has(s)).map((s) => [s, before, a])]) {
      if (spec.startsWith('node:')) continue;
      const target = tr.resolve(path, spec);
      const loaded = target && tr.of(target);
      if (!loaded || effectful(loaded) || o.top.some((s) => s.from === spec && !s.imports.length)) addWhole(path, `${path} imports ${spec} differently`);
    }
    for (const s of after.top.filter((x) => x.kind === 'import')) {
      const target = b.resolve(path, s.from), loaded = target && b.of(target);
      const missing = loaded && !loaded.top.some((x) => x.exported.includes('*')) && s.imports.find((x) => x.imported !== '*' && !exportsOf(loaded).has(x.imported));
      if (missing) addWhole(path, `${path} imports ${missing.imported}, which ${target} does not export`);
    }

    for (const s of [...onlyIn(before, after), ...onlyIn(after, before)]) {
      if (s.kind === 'import') continue;
      if (s.kind === 'effect') { addWhole(path, module); continue; }
      if (s.kind === 'reexport' && s.exported.includes('*')) addWhole(path, module);
      for (const name of new Set([...s.names, ...s.exported])) { names.add(name); spread(path, name, `${name} of ${path} changed`); }
    }
    const gone = [...exportsOf(before)].filter((n) => !exportsOf(after).has(n));
    for (const { file, bindings: used } of gone.length ? b.importersOf(path) : []) {
      if (used.some((x) => gone.includes(x.imported))) addWhole(file, `${file} imports a name ${path} no longer exports`);
    }

    for (const key of new Set([...before.keys.keys(), ...after.keys.keys()])) {
      const x = before.keys.get(key), y = after.keys.get(key), name = bareName(key);
      if (x?.text !== y?.text) names.add(name);
      if (x && y) {
        if (x.text !== y.text) addKey(path, key, `function changed: ${path}#${key}`);
      } else if (x) {
        addKey(path, key, `function removed: ${path}#${key}`);
        spread(path, name, `function removed: ${path}#${key}`);
      } else {
        const why = `function added: ${path}#${key}`;
        const around = parentKey(key);
        if (around && after.keys.has(around)) addKey(path, around, why);
        else if (y.member) for (const s of after.top.filter((t) => [...t.names].some((n) => key.startsWith(`${n}>`)))) for (const n of s.names) spread(path, n, why);
        if (!spread(path, name, why) && !(around && after.keys.has(around))) addWhole(path, why);
      }
    }
  }
  return { changes, keys, whole, named, names, a, b };
}

/** The tests that in the least time run `share` of all recorded functions: greedy, by new functions per second. */
export function coreSet(tests, share = CORE_SHARE) {
  const all = new Set();
  for (const t of Object.values(tests)) for (const f of t.fns) all.add(f);
  const left = new Set(all), chosen = [];
  const worth = (path) => { let n = 0; for (const f of tests[path].fns) if (left.has(f)) n++; return n / (0.3 + (tests[path].s ?? TIMEOUT_MS / 1000)); };
  // lazy greedy: a test's worth only falls, so the head of the sorted list is re-weighed until it stays at the head
  const queue = Object.keys(tests).map((path) => ({ path, w: worth(path) })).sort((x, y) => x.w - y.w);
  while (all.size - left.size < Math.ceil(all.size * share - 1e-9) && queue.length) {
    const top = queue.pop();
    top.w = worth(top.path);
    if (top.w === 0) continue;
    if (queue.length && top.w < queue.at(-1).w) {
      let lo = 0, hi = queue.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (queue[mid].w < top.w) lo = mid + 1; else hi = mid; }
      queue.splice(lo, 0, top);
      continue;
    }
    chosen.push(top.path);
    for (const f of tests[top.path].fns) left.delete(f);
  }
  return chosen;
}

/**
 * The test files to run at `head` for the change since `base`. record: { commit, tests } as unpack() gives it, or null.
 * Answers Map test file -> why, and `everything` when the reason holds for all of them.
 */
export function choose({ repo, base, head, record, core = true }) {
  const present = repo.files(head).filter(suiteOf);
  const all = (why) => ({ chosen: new Map(present.map((t) => [t, why])), everything: why });
  if (!record) return all('no record');
  const pr = analyse(repo, base, head);
  const environment = pr.changes.find((c) => ENVIRONMENT.test(c.path));
  if (environment) return all(`the test environment changed: ${environment.path}`);
  const drift = record.commit === base ? null : analyse(repo, record.commit, base);

  const chosen = new Map(), here = new Set(present);
  const take = (test, why) => { if (here.has(test) && !chosen.has(test)) chosen.set(test, why); };
  const users = (list) => {
    const m = new Map();
    for (const [test, t] of Object.entries(record.tests)) for (const x of list(t)) m.get(x)?.push(test) ?? m.set(x, [test]);
    return m;
  };
  const ran = users((t) => t.fns), loaded = users((t) => t.loaded), read = users((t) => t.reads), listed = users((t) => t.dirs ?? []);

  const touched = new Set(pr.changes.map((c) => c.path));
  for (const c of pr.changes) if (suiteOf(c.path)) take(c.path, 'test file itself changed');
  for (const t of present) if (!known(record.tests[t])) take(t, 'file not in the record');
  for (const c of drift?.changes ?? []) if (suiteOf(c.path)) take(c.path, 'test file changed since the record');

  // who calls a function now that did not when the record was made: the drift's changed functions, by the names they mention
  const callers = new Map();
  for (const id of drift?.keys.keys() ?? []) {
    const [path, key] = id.split('#');
    for (const name of drift.b.of(path)?.keys.get(key)?.refs ?? []) callers.get(name)?.push({ path, key }) ?? callers.set(name, [{ path, key }]);
  }
  const whole = (path, why, seen = new Set()) => {
    seen.add(path);
    for (const t of loaded.get(path) ?? []) take(t, why);
    // a file that began to import this one after the record was made
    for (const { file } of drift?.changes.length && isJs(path) ? drift.b.importersOf(path) : []) {
      if (!seen.has(file) && drift.changes.some((c) => c.path === file)) whole(file, why, seen);
    }
  };
  const reached = new Set();
  const reach = (path, key, why) => {
    const id = `${path}#${key}`;
    if (reached.has(id)) return;
    reached.add(id);
    const who = ran.get(id);
    for (const t of who ?? []) take(t, why);
    for (const c of callers.get(bareName(key)) ?? []) {
      if (c.path === path || drift.b.importersOf(path).some((i) => i.file === c.path)) reach(c.path, c.key, why);
    }
    // callers found in the drift add to the choice and never stand in for the fallback: a stale record takes no less than a fresh one
    if (who) return;
    const around = parentKey(key);
    if (around && (pr.b.of(path)?.keys.has(around) || pr.a.of(path)?.keys.has(around))) reach(path, around, why);
    else if (pr.a.of(path)?.keys.has(key)) whole(path, `${why} (no test ran it)`);
  };
  for (const [id, why] of pr.keys) { const [path, key] = id.split('#'); reach(path, key, why); }
  for (const [path, why] of pr.whole) {
    whole(path, why);
    if (!loaded.has(path) && !read.has(path) && !isJs(path)) {
      for (const t of repo.naming(head, posix.basename(path))) if (suiteOf(t)) take(t, `${why}; it names the file`);
    }
  }
  for (const [test, why] of pr.named) take(test, why);
  for (const { path, status } of pr.changes) {
    for (const t of read.get(path) ?? []) take(t, `it reads ${path}`);
    if (status !== 'M') for (const t of listed.get(posix.dirname(path)) ?? []) take(t, `it lists ${posix.dirname(path)}, where ${path} ${status === 'A' ? 'is new' : 'was'}`);
    if (isJs(path) && !loaded.has(path) && !read.has(path) && !suiteOf(path)) {
      for (const t of repo.naming(head, posix.basename(path))) if (suiteOf(t)) take(t, `it names ${path}, which the record never saw`);
    }
  }
  if (pr.changes.some((c) => BUNDLE_INPUT.test(c.path))) {
    for (const t of FRESHNESS) take(t, 'bundle freshness');
    for (const [t, e] of Object.entries(record.tests)) {
      if (e.built) take(t, 'bundle freshness: it runs the bundler');
      // npm test builds before it tests: what a test reads or loads under dist/ is made of these sources, committed or not
      else if ([...e.loaded, ...e.reads].some((file) => BUILT.test(file))) take(t, 'bundle freshness: it uses a built file');
    }
  }
  for (const [t, e] of Object.entries(record.tests)) {
    if (e.ok && !e.lost) continue;
    if (!e.loaded.length || [...e.loaded, ...e.reads].some((p) => touched.has(p))) take(t, `record incomplete (${e.ok ? 'a process left no coverage' : 'it was red'})`);
  }
  if (pr.changes.length) {
    for (const [t, e] of Object.entries(record.tests)) {
      if (e.tree) take(t, 'it starts a program that reads the tree');
      if (e.always) take(t, 'always: it cannot be recorded');
    }
  }
  if (core) for (const t of coreSet(record.tests)) take(t, 'core set');
  return { chosen, everything: null, pr };
}

/**
 * The tests that count for a changed function, told apart by its blocks: those that ran a changed block and those with no blocks of it.
 * null when the record cannot tell (no blocks, or a changed block is newer than the record) or no test ran a changed block: then every
 * test that ran the function counts. `note` hears of a changed block that no test ran.
 */
function byBlocks({ repo, record, pr, id, runners, note }) {
  const has = new Map(runners.map((t) => [t, new Set((record.tests[t].blocks ?? []).filter((b) => b.startsWith(`${id}#`)))]));
  const told = runners.filter((t) => has.get(t).size);
  if (!told.length) return null;
  const [path, key] = id.split('#');
  const at = (ref) => blocksOnce(repo.read(ref, path) ?? '').get(key)?.blocks ?? [];
  const before = at(pr.a.ref), after = at(pr.b.ref), recorded = new Set(at(record.commit).map((b) => b.hash));
  const count = (list, hash) => list.filter((b) => b.hash === hash).length;
  const changed = before.filter((b) => count(after, b.hash) < count(before, b.hash));
  if (!changed.length || changed.some((b) => !recorded.has(b.hash))) return null;
  const ran = (t, b) => has.get(t).has(`${id}#${b.hash}`);
  // a claim only when every test of the function was looked into
  if (told.length === runners.length) for (const b of changed) if (!told.some((t) => ran(t, b))) note(`${path}:${b.line} in ${key}: no test runs this line`);
  const hit = told.filter((t) => changed.some((b) => ran(t, b)));
  return hit.length ? [...hit, ...runners.filter((t) => !has.get(t).size)] : null;
}

const WORD = /[A-Za-z_$][\w$]*/g;
const stemOf = (path) => posix.basename(path).replace(/(\.(test|spec))?\.[^.]+$/, '');

/**
 * What speaks for each chosen test turning red, for order(): Map test -> features.
 *  self: the change touches it. lacks: the record says nothing about it. compares: it compares a built file of a changed bundle. fresh: it uses one. reads: it reads or names a
 *  changed file. imports: changed sources it imports itself. stem: it is named after a changed file. ran: the changed functions it ran,
 *  each worth 1 / the tests that ran it, or ran its changed block where the record has blocks. names: the changed names its text mentions,
 *  each the rarer the more. note: a line for stderr.
 */
export function features({ repo, head, record, chosen, pr, note = () => {} }) {
  const changed = pr.changes.map((c) => c.path), sources = changed.filter((p) => !suiteOf(p));
  const touched = new Set(changed);
  const tests = [...chosen.keys()];
  repo.load?.(head, tests);

  const mentions = new Map(), mentioning = new Map();
  const wanted = new Set([...pr.names].filter((n) => n.length >= 4));
  for (const t of repo.files(head).filter(suiteOf)) {
    if (!wanted.size) break;
    const found = new Set((repo.read(head, t)?.match(WORD) ?? []).filter((w) => wanted.has(w)));
    for (const w of found) mentioning.set(w, (mentioning.get(w) ?? 0) + 1);
    if (chosen.has(t)) mentions.set(t, found);
  }
  const imports = new Map();
  for (const path of sources) if (isJs(path)) for (const { file } of pr.b.importersOf(path)) if (chosen.has(file)) imports.set(file, (imports.get(file) ?? 0) + 1);

  const ranBy = new Map();   // changed function -> the tests that ran it
  for (const [t, e] of Object.entries(record.tests)) for (const f of e.fns) if (pr.keys.has(f)) ranBy.get(f)?.push(t) ?? ranBy.set(f, [t]);
  for (const [id, runners] of ranBy) ranBy.set(id, new Set(byBlocks({ repo, record, pr, id, runners, note }) ?? runners));
  const bundle = changed.some((p) => BUNDLE_INPUT.test(p));
  const stems = sources.map(stemOf).filter((s) => s.length >= 4 && s !== 'index');

  return new Map(tests.map((t) => {
    const e = record.tests[t], why = chosen.get(t);
    return [t, {
      s: e?.s ?? null,
      self: touched.has(t),
      lacks: !known(e),
      // not from `why`: a test taken for another reason first is a freshness test all the same
      fresh: bundle && (FRESHNESS.includes(t) || !!e?.built || [...(e?.loaded ?? []), ...(e?.reads ?? [])].some((p) => BUILT.test(p))),
      compares: bundle && (FRESHNESS.includes(t) || (e?.reads ?? []).some((p) => BUILT.test(p))),
      reads: /^it (reads|lists|names)/.test(why) || !!e?.tree || (e?.reads ?? []).some((p) => touched.has(p)),   // git or python over the tree reads it all
      imports: imports.get(t) ?? 0,
      stem: stems.some((s) => stemOf(t).includes(s)),
      names: [...(mentions.get(t) ?? [])].reduce((n, w) => n + 1 / mentioning.get(w), 0),
      ran: [...ranBy.values()].reduce((n, who) => n + (who.has(t) ? 1 / who.size : 0), 0),
    }];
  }));
}

/** The chosen tests, the likeliest to turn red first. The rule was picked by replaying past reds: the comparisons of a changed bundle, then
 *  the test files the change touches, then those the record says nothing about, then the most evidence a second. Reading, importing or being named after a changed file is the
 *  evidence that counts; the functions run and the names mentioned settle the order among those, and a function that nearly all run
 *  weighs next to nothing, so only its direct tests come early. */
export function order(found) {
  const rank = ([, f]) => {
    const s = f.s ?? 5, direct = f.fresh || f.reads || f.imports > 0 || f.stem;
    return [f.compares, f.self, f.lacks, f.compares ? 0 : (f.ran + f.names + direct) / (s + 0.3), -s].map(Number);
  };
  return [...found].map((x) => [x[0], rank(x)])
    .sort((x, y) => { const i = x[1].findIndex((v, k) => v !== y[1][k]); return i < 0 ? x[0].localeCompare(y[0]) : y[1][i] - x[1][i]; })
    .map(([t]) => t);
}

/** The best of an ordered list that fit into `seconds` of serial time: one too long is passed over, a shorter one after it still goes in. */
export function fit(list, seconds, timeOf) {
  const times = list.map(timeOf).filter((s) => s != null).sort((a, b) => a - b);
  const usual = times[times.length >> 1] ?? 5;   // a file the record has no time for counts as a middling one
  let left = seconds;
  return list.filter((t) => { const s = timeOf(t) ?? usual; if (s > left) return false; left -= s; return true; });
}

/** One part of a list of test files: a suite's, and of those shard k of n by position. */
export function split(list, { suite = null, shard = null } = {}) {
  const guards = new Set(PERF_GUARDS.map((f) => `packages/arena-node/test/${f}`));
  const nameOf = (t) => (guards.has(t) ? 'perf' : suiteOf(t).dir.slice('packages/'.length));
  const part = suite === null ? [...list] : list.filter((t) => nameOf(t) === suite);   // in the order given
  if (!shard) return part;
  const [k, n] = shard;
  if (!(Number.isInteger(k) && Number.isInteger(n) && n > 0 && k >= 0 && k < n)) throw new Error(`no shard ${k} of ${n}`);
  return part.filter((_, i) => i % n === k);
}

const USAGE = 'usage: node tools/affected-tests.mjs (<base> <head> [--budget minutes] | --all [head] | --check [head]) [--map file] [--suite name] [--shard k n]';

export function main(argv, { repo = gitRepo(ROOT), resolve = commitOf, out = (s) => process.stdout.write(s), err = (s) => console.error(s) } = {}) {
  const value = (flag, n = 1) => { const i = argv.indexOf(flag); return i < 0 ? null : argv.splice(i, n + 1).slice(1); };
  const map = value('--map')?.[0], suite = value('--suite')?.[0], shard = value('--shard', 2)?.map(Number);
  const all = value('--all', 0) !== null, check = value('--check', 0) !== null;
  const asked = value('--budget'), budget = asked === null ? null : Number(asked[0]);
  if (((all || check) ? argv.length > 1 : argv.length !== 2) || (asked !== null && !(budget > 0 && !all && !check))) { err(USAGE); return 2; }
  const revs = (all || check) ? [argv[0] ?? 'HEAD'] : argv;
  const commits = revs.map(resolve), head = commits.at(-1);

  let record = null;
  try {
    const raw = map && !all && readMap(map);
    if (raw && !repo.exists(raw.commit)) err(`no record: ${map} was made at ${raw.commit}, a commit this clone does not have`);
    else if (raw) record = { commit: raw.commit, tests: unpack(raw) };
  } catch (e) {
    err(`no record: ${map}: ${e.message}`);
  }

  const files = repo.files(head), present = files.filter(suiteOf).sort();
  const print = (list) => out(split(list, { suite, shard }).map((t) => `${t}\n`).join(''));
  const lost = orphans(files);
  const end = () => {
    for (const t of lost) err(`${t}: no suite runs this test file (SUITES in tools/affected-lib.mjs)`);
    return lost.length ? 1 : 0;
  };
  if (all) {
    print(present);
    return end();
  }
  if (check) {
    const missing = present.filter((t) => !known(record?.tests[t]));
    print(missing);
    err(`${present.length} test files: ${present.length - missing.length} in the record, ${missing.length} not in it (printed; they run)`);
    return end();
  }
  const { chosen, everything, pr } = choose({ repo, base: commits[0], head, record });
  if (everything) {
    const list = split([...chosen.keys()].sort(), { suite, shard });
    out(list.map((t) => `${t}\n`).join(''));
    err(`${everything}: all ${list.length} test files${budget === null ? '' : '; nothing to order them by, so no budget is applied'}`);
    return end();
  }
  const ranked = split(order(features({ repo, head, record, chosen, pr, note: err })), { suite, shard });
  const list = budget === null ? ranked : fit(ranked, budget * 60, (t) => record.tests[t]?.s);
  out(list.map((t) => `${t}\n`).join(''));
  for (const t of list) err(`${t}: ${chosen.get(t)}`);
  const seconds = list.reduce((n, t) => n + (record.tests[t]?.s ?? 0), 0);
  const unknown = list.filter((t) => record.tests[t]?.s == null).length;
  err(`${list.length} test files, ${Math.round(seconds)} s recorded${unknown ? ` (${unknown} without a time)` : ''}; record made at ${record.commit.slice(0, 10)}`);
  if (budget !== null) err(`${budget} min budget: ${ranked.length - list.length} of ${ranked.length} chosen test files left out; the pull request's run takes them all`);
  return end();
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const commitOf = (rev) => execFileSync('git', ['rev-parse', '--verify', `${rev}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim();

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
