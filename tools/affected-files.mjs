#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE TEST FILES A CHANGE CAN REACH (kanban #7569): a test file runs when the change touches it, or anything it loads or names, directly or
// through others. Both sides of the change are read from git: no record, no test run, but arena-node's packages must be installed (acorn).
// In doubt it takes more:
//   - an import, and a text in the code that names a tracked file, by path or by its last name (product code: only its own package's), counts as a use of it;
//   - a folder that the code names and lists, or names to put a file's name behind it or to hand it on, counts as a use of all that is in it.
//     wordsOf says which texts are read and which folders count;
//   - a data file (no code, page, script or prose) also takes every test of its own package: its name may be put together in any way;
//   - a package whose tests start with a build: its files that name something built use the build script, and so all it builds from;
//   - EVERYTHING: a change of CI, a lock file, the test tools, the protocol package, what the games of other repositories load (they are
//     fetched in CI and not in git here, so nobody sees which tests load them), and any file but prose that no test leads to;
//   - on every change: the tests that list the whole repository (sideOf's `whole`), and ALWAYS, whose reading is not seen in their text.
//
//     node tools/affected-files.mjs <base> <head> [--json]     the test files, one per line; stderr says why
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const acorn = createRequire(new URL('../packages/arena-node/package.json', import.meta.url))('acorn');

/** A test file as ci.yml runs it: directly in the test folder of one of these packages. */
const TEST = /^packages\/(arena-node|arena-client|arena-protocol|arena-installer|arena-web|orange-pill-run|arena-sdk|arena-donor|arena-attestor)\/test\/[^/]+\.test\.m?js$/;
export const isTest = (path) => TEST.test(path);
const CODE = /\.[cm]?jsx?$/;
/** Read for what they name, although they are no JavaScript: pages, scripts, and an app's list of the modules it registers. */
const NAMES = /\.(html|sh)$|(^|\/)app\.json$/;
const DATA = /^(?!.*\.([cm]?jsx?|html|sh)$)/;
/** folder of built files -> the scripts that build it first in that package's own `npm test`. Other packages load the built files git has. */
export const BUILT = {
  'packages/arena-web/dist': ['packages/arena-web/tools/build.mjs'],
  'packages/arena-client/dist': ['packages/arena-client/tools/bundle.js', 'packages/arena-client/tools/bundle-curve.js'],
};
/** file -> what it starts or loads under a name it puts together at run time (the function record of kanban #7569 saw it). */
export const STARTS = {
  'packages/arena-installer/src/service.js': ['packages/arena-node/src/run.js'],
  'packages/arena-installer/src/apps.js': ['packages/orange-pill-run/app.json'],
};
/** Tests, their helpers and the tools: a bare name they mention may be any file. Product code names its own package's files, and nothing in a test folder. */
const OUTSIDE = /(^|\/)(test|tools|e2e)\//;
const PROSE = /(^|\/)(spec|docs|legacy|attic|notes)\/|\.(md|txt)$|(^|\/)(LICENSE|NOTICE)[^/]*$/;
const EVERYTHING = [
  [/^\.github\//, 'CI'],
  [/(^|\/)(package|package-lock|apps\.lock)\.json$/, 'a lock file'],
  [/^tools\/(test-tmp|test-keep-alive|fetch-apps|affected-files|pr-tests|same-tree|new-reds)\.mjs$|\/test\/(perf-guards\.mjs|timings\.json)$/, 'the test tools'],
  [/^packages\/arena-protocol\//, 'the protocol package'],
];
/** The one door the games of other repositories load this one through. */
const APPS_LOAD = /^packages\/arena-sdk\/src\//;
export const ALWAYS = ['packages/arena-installer/test/license-headers-5074.test.js', 'packages/arena-node/test/owner-bundle-fresh.test.js', 'packages/arena-node/test/client-reads-gate-5113.test.js'];

/** A longer text is a page or a program written into the code; the few names of files in such texts are comments and links, not uses. */
const TEXT_MAX = 4000;
const LISTS = /\b(readdir(Sync)?|opendir(Sync)?|glob(Sync)?|cpSync)\b|ls-files|ls-tree/;

/** Every text in the code: its strings and the fixed parts of its templates. A file that is no plain JavaScript gives every run of three or more characters. */
export function textsOf(source) {
  for (const sourceType of ['module', 'script']) {
    const out = [];
    try {
      acorn.parse(source, { ecmaVersion: 'latest', sourceType, allowHashBang: true, allowReturnOutsideFunction: true, onToken: (t) => { if ((t.type.label === 'string' || t.type.label === 'template') && t.value) out.push(t.value); } });
      return out;
    } catch { /* the other kind, then every run of characters */ }
  }
  return source.match(/[\w@./-]{3,}/g) || [];
}

/** The words of a file that can name another, once each, with the paths each may mean, the file's package, whether it is in a test, tools or e2e folder, and
 * whether it is a test, or a test's helper, that lists the whole repository. Not read: a text of over TEXT_MAX characters and, in a file that lists
 * nothing, a word without a dot or a slash. `folder`, the paths that count as a use of a whole folder:
 *   - a test, or a file in a test or e2e folder, that lists: every folder it names but the top one, which like packages/ makes it `whole`;
 *   - other code that lists: a folder named with a slash ('src/', '../sim'), but not its package, packages/, or one that is or lies in a test, tools or
 *     e2e folder;
 *   - a test that does not list: a folder named with its last slash ('fixtures/' + name); other code: such a one named from where it is ('../src/sim/').
 *     Neither counts for the package, packages/, or a folder called src, test or tools. */
export function wordsOf(path, source) {
  const lists = LISTS.test(source), inTests = OUTSIDE.test(path), aTest = /(^|\/)(test|e2e)\//.test(path), parts = path.split('/'), pkg = parts[0] === 'packages' ? parts.slice(0, 2).join('/') : '.', words = new Map();
  for (const text of textsOf(source)) {
    if (text.length > TEXT_MAX) continue;
    for (const word of text.match(/[\w@./-]+/g) || []) {
      if (words.has(word) || !(lists || /[./]/.test(word))) continue;
      const at = new Set([posix.dirname(path), pkg, ...(word.startsWith('.') ? [] : ['.'])].map((from) => posix.normalize(posix.join(from, word)).replace(/\/$/, '')));
      words.set(word, { at: [...at], bare: !word.includes('/'),
        folder: lists ? [...at].filter((d) => d !== '.' && (aTest || (/\w.*\/|\/.*\w/.test(word) && d !== pkg && d !== 'packages' && !OUTSIDE.test(`${d}/`))))
          : (aTest || word.startsWith('.')) && /\w\/$/.test(word) ? [...at].filter((d) => d !== '.' && d !== pkg && d !== 'packages' && !/(^|\/)(src|test|tools)$/.test(d)) : [] });
    }
  }
  return { inTests, pkg, words, whole: lists && aTest && [...words.values()].some((w) => w.at.includes('.') || w.at.includes('packages')) };
}

/** What a file names in one tree (see treeOf), by its words: { files, folders }. */
export function usesOf(path, { inTests, pkg, words }, tree) {
  const files = new Set((STARTS[path] || []).filter((f) => tree.files.has(f))), folders = new Set();
  for (const [word, { at, bare, folder }] of words) {
    for (const f of at) {
      if (tree.files.has(f)) files.add(f);
      for (const [built, by] of Object.entries(BUILT)) if (`${f}/`.startsWith(`${built}/`) && built.startsWith(`${pkg}/`)) for (const b of by) if (tree.files.has(b)) files.add(b);
    }
    for (const d of folder) if (tree.folders.has(d)) folders.add(d);
    if (bare) for (const f of tree.byName.get(word) || []) if (!isTest(f) && (inTests || f.startsWith(`${pkg}/`))) files.add(f);
  }
  files.delete(path);
  if (!inTests) for (const f of files) if (/(^|\/)test\//.test(f)) files.delete(f);
  return { files, folders };
}

export function treeOf(paths) {
  const files = new Set(paths), folders = new Set(['.']), byName = new Map();
  for (const p of paths) {
    for (let d = posix.dirname(p); !folders.has(d); d = posix.dirname(d)) folders.add(d);
    const name = posix.basename(p);
    byName.get(name)?.push(p) ?? byName.set(name, [p]);
  }
  return { files, folders, byName };
}

/** (path, changed) -> the files that use it, over a whole tree; those that list a folder it is in only when it changed itself: they read
 * its text, and do not run what it uses. uses: path -> { files, folders }. */
export function usersOf(uses) {
  const users = new Map(), readers = new Map(), add = (m, k, v) => { (m.get(k) ?? m.set(k, new Set()).get(k)).add(v); };
  for (const [path, u] of uses) { for (const f of u.files) add(users, f, path); for (const d of u.folders) add(readers, d, path); }
  return (path, changed = false) => {
    const out = new Set(users.get(path));
    if (changed) for (let d = posix.dirname(path); d !== '.'; d = posix.dirname(d)) for (const r of readers.get(d) || []) out.add(r);
    return out;
  };
}

/** `changed` and every file it leads to by one tree's users, as a Set. */
export function reached(changed, users) {
  const seen = new Set([changed]), todo = [changed];
  for (let at; (at = todo.pop());) for (const u of users(at, at === changed)) if (!seen.has(u)) { seen.add(u); todo.push(u); }
  return seen;
}

/** The choice: { all: why | null, tests: Map path -> why }. sides: [{ paths, users, whole }] of base and head. */
export function choose(changed, sides) {
  const head = sides.at(-1).paths, tests = new Map(), every = (why) => ({ all: why, tests: new Map(head.filter(isTest).map((p) => [p, why])) });
  for (const c of changed) for (const [re, what] of EVERYTHING) if (re.test(c)) return every(`${what}: ${c}`);
  const have = new Set(head);
  for (const c of changed) {
    // by name only: a test that lists the folder a code file is in reads it, but need not run it
    const named = sides.flatMap(({ users }) => [...reached(c, (path) => users(path))]), hit = new Set(sides.flatMap(({ users }) => [...reached(c, users)]).filter(isTest));
    if (named.some((p) => APPS_LOAD.test(p))) return every(`the games load ${c}`);
    if (DATA.test(c) && !PROSE.test(c)) for (const p of head) if (isTest(p) && c.startsWith(p.slice(0, p.indexOf('/test/') + 1))) hit.add(p);
    if (!PROSE.test(c) && !(CODE.test(c) ? named.some(isTest) : hit.size)) return every(`no test leads to ${c}`);
    for (const t of hit) if (have.has(t) && !tests.has(t)) tests.set(t, c);
  }
  for (const t of [...ALWAYS, ...sides.at(-1).whole]) if (have.has(t) && !tests.has(t)) tests.set(t, 'on every change');
  return { all: null, tests };
}

/** The files whose text is read: code, pages, scripts and app.json of this repository, not what a build or somebody else made. */
export const isRead = (path) => (CODE.test(path) || NAMES.test(path)) && !/\/(dist|vendor)\/|\.min\.js$/.test(path);
/** One side of a change: all its paths, and path -> wordsOf for those that are read. */
export function sideFrom(paths, words) {
  const tree = treeOf(paths), users = usersOf(new Map([...words].map(([p, w]) => [p, usesOf(p, w, tree)])));
  return { paths, users, whole: new Set([...words].filter(([, w]) => w.whole).flatMap(([p]) => [...reached(p, (path) => users(path))].filter(isTest))) };
}

const git = (args, input) => execFileSync('git', args, { input, maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'inherit'] });
const read = new Map();   // blob and path -> its words: both sides of a change share nearly all files
/** One side of a change, read from git: the whole tree, whatever folder of the checkout this runs in. */
export function sideOf(commit) {
  const rows = git(['ls-tree', '-r', '--full-tree', '-z', commit]).toString().split('\0').filter(Boolean).map((l) => /^(\d+) \w+ (\w+)\t(.*)$/.exec(l)).filter((m) => m && m[1] !== '120000');
  const code = rows.filter((m) => isRead(m[3]));
  const key = (m) => `${m[2]} ${m[3]}`, need = code.filter((m) => !read.has(key(m)));
  const out = need.length ? git(['cat-file', '--batch'], need.map((m) => m[2]).join('\n') + '\n') : Buffer.alloc(0);
  for (let at = 0, i = 0; i < need.length; i++) {
    const nl = out.indexOf(10, at), size = Number(out.subarray(at, nl).toString().split(' ')[2]);
    read.set(key(need[i]), wordsOf(need[i][3], out.subarray(nl + 1, nl + 1 + size).toString())); at = nl + 1 + size + 1;
  }
  return sideFrom(rows.map((m) => m[3]), new Map(code.map((m) => [m[3], read.get(key(m))])));
}
export const changedBetween = (base, head) => git(['diff', '--name-only', '--no-relative', '--no-renames', '-z', base, head]).toString().split('\0').filter(Boolean);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head] = process.argv.slice(2);
  if (!head) { console.error('usage: node tools/affected-files.mjs <base> <head> [--json]'); process.exit(2); }
  const got = choose(changedBetween(base, head), [sideOf(base), sideOf(head)]);
  if (process.argv.includes('--json')) console.log(JSON.stringify({ all: got.all, tests: [...got.tests] }));
  else for (const t of [...got.tests.keys()].sort()) console.log(t);
  console.error(got.all ? `every test file (${got.tests.size}): ${got.all}` : `${got.tests.size} test files`);
}
