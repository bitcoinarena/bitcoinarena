// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7569: from a change to the test files it can affect. The choice on made-up repositories and records, and the recording hook on
// a tree of three small files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blocksOf, byEndOf, keyOfRange, orphans, outline, ranBlocks } from '../../../tools/affected-lib.mjs';
import { blockPlan, collect, overlay, pack, unpack } from '../../../tools/affected-record.mjs';
import { FRESHNESS, choose, coreSet, features, fit, main, order, specifiers } from '../../../tools/affected-tests.mjs';

const S = 'packages/arena-node/src', T = 'packages/arena-node/test';
const t = (name) => `${T}/${name}.test.js`;

const BASE = {
  [`${S}/limits.js`]: `export const MOST = 5;\n`,
  [`${S}/a.js`]: [
    `import { MOST } from './limits.js';`,
    `const table = { seat: () => 1 };`,
    `export function take(n) { return n < MOST; }`,
    `export function give(n) { return table[n](); }`,
    `export function idle() { return 0; }`,
    `export function outer() { return function inner() { return 1; }; }`,
  ].join('\n'),
  [`${S}/page.html`]: '<p>one</p>',
  [t('take')]: `import '../src/a.js';`,
  [t('give')]: `import '../src/a.js';`,
  [t('other')]: `import '../src/b.js';`,
  [t('words')]: `// page.html`,
};

const entry = (fns, more = {}) => ({ s: 1, ok: true, lost: 0, built: false, fns: fns.map((f) => `${S}/a.js#${f}`), loaded: [`${S}/a.js`, `${S}/limits.js`], reads: [], dirs: [], ...more });
const RECORD = {
  commit: 'base',
  tests: {
    [t('take')]: entry(['take', 'outer']),
    [t('give')]: entry(['give']),
    [t('other')]: entry([], { loaded: [`${S}/b.js`] }),
    [t('words')]: entry([], { loaded: [], reads: [`${S}/words.txt`] }),
  },
};

function repo(commits) {
  return {
    changes: (from, to) => [...new Set([...Object.keys(commits[from]), ...Object.keys(commits[to])])].filter((p) => commits[from][p] !== commits[to][p])
      .map((path) => ({ path, status: !(path in commits[from]) ? 'A' : !(path in commits[to]) ? 'D' : 'M' })),
    read: (ref, path) => commits[ref][path] ?? null,
    files: (ref) => Object.keys(commits[ref]),
    naming: (ref, word) => Object.keys(commits[ref]).filter((p) => commits[ref][p].includes(word)),
    imports: (ref) => Object.entries(commits[ref]).flatMap(([p, text]) => specifiers(text).map((spec) => [p, spec])),
  };
}

/** The tests chosen for BASE with `edit` applied, the core set left out. */
function chosenFor(edit, { record = RECORD, core = false } = {}) {
  const head = { ...BASE, ...edit };
  for (const [path, text] of Object.entries(head)) if (text === null) delete head[path];
  const { chosen } = choose({ repo: repo({ base: BASE, head }), base: 'base', head: 'head', record, core });
  return Object.fromEntries([...chosen].map(([path, why]) => [path.slice(T.length + 1, -'.test.js'.length), why]));
}
const change = (from, to, file = `${S}/a.js`) => { assert.ok(BASE[file].includes(from), from); return { [file]: BASE[file].replace(from, to) }; };
const names = (chosen) => Object.keys(chosen).sort();

test('#7569: a changed function takes the tests that ran it; comments and layout take none', () => {
  assert.deepEqual(chosenFor(change('n < MOST', 'n <= MOST')), { take: `function changed: ${S}/a.js#take` });
  assert.deepEqual(chosenFor(change('export function take', '// a note\nexport   function take')), {});
});

test('#7569: a changed constant takes the tests of every function that names it, in the files that import it', () => {
  assert.deepEqual(names(chosenFor(change('5', '6', `${S}/limits.js`))), ['take']);
});

test('#7569: top-level code, a value made by a call, and a file that cannot be read take every test that loaded the file', () => {
  for (const edit of [change('const table', 'register();\nconst table'), change('const table', 'const extra = load();\nconst table'), change('return n < MOST; }', 'return ((;')]) {
    assert.deepEqual(names(chosenFor(edit)), ['give', 'take']);
  }
});

test('#7569: a function no test ran takes those of the function around it, else the whole file', () => {
  assert.deepEqual(names(chosenFor(change('return 1; }; }', 'return 2; }; }'))), ['take']);
  assert.deepEqual(names(chosenFor(change('return 0;', 'return 9;'))), ['give', 'take']);
});

test('#7569: a new function goes with whoever calls it; a new entry of a table that nothing names takes the whole file', () => {
  const called = chosenFor(change('return n < MOST; }', 'return fits(n); }\nfunction fits(n) { return n < MOST; }'));
  assert.deepEqual(names(called), ['take']);
  assert.deepEqual(names(chosenFor(change('seat: () => 1 }', 'seat: () => 1, stake: () => 2 }'))), ['give', 'take']);
});

test('#7569: a page takes the tests that read it, and the tests that name it when none did', () => {
  const read = { ...RECORD, tests: { ...RECORD.tests, [t('other')]: entry([], { reads: [`${S}/page.html`] }) } };
  assert.deepEqual(chosenFor({ [`${S}/page.html`]: '<p>two</p>' }, { record: read }), { other: `it reads ${S}/page.html` });
  assert.deepEqual(names(chosenFor({ [`${S}/page.html`]: '<p>two</p>' })), ['words']);
});

test('#7569: a changed or new test file runs, a lock file or no record takes everything', () => {
  assert.deepEqual(chosenFor({ [t('give')]: '// changed', [t('new')]: '// new' }), { give: 'test file itself changed', new: 'test file itself changed' });
  const without = { ...RECORD, tests: { [t('take')]: RECORD.tests[t('take')] } };
  assert.equal(chosenFor({}, { record: without }).give, 'file not in the record');
  assert.equal(names(chosenFor({ 'packages/arena-node/package-lock.json': '{}' })).length, 4);
  assert.equal(names(chosenFor({}, { record: null })).length, 4);
});

test('#7569: a test whose record is incomplete runs when a file it loaded changes', () => {
  for (const half of [{ ok: false }, { lost: 1 }]) {
    const record = { ...RECORD, tests: { ...RECORD.tests, [t('give')]: entry([], half) } };
    assert.deepEqual(names(chosenFor(change('n < MOST', 'n <= MOST'), { record })), ['give', 'take']);
    assert.deepEqual(chosenFor({ [`${S}/page.html`]: '<p>two</p>' }, { record }).give, undefined);
  }
});

test('#7569: a test that runs git or python over the tree runs on every change', () => {
  const record = { ...RECORD, tests: { ...RECORD.tests, [t('words')]: entry([], { loaded: [], tree: true }) } };
  assert.deepEqual(chosenFor(change('n < MOST', 'n <= MOST'), { record }).words, 'it starts a program that reads the tree');
  assert.deepEqual(chosenFor({}, { record }), {});
});

test('#7569: a change under a bundle\'s sources takes the freshness tests and the users of built files', () => {
  const user = 'packages/arena-client/test/page-copy.test.js', built = { [user]: entry([], { loaded: [], reads: ['packages/arena-client/dist/arena-client.js'] }) };
  const fresh = Object.fromEntries(FRESHNESS.map((path) => [path, '']));
  const base = { ...BASE, ...fresh, [user]: '' }, record = { commit: 'base', tests: { ...RECORD.tests, ...built, ...Object.fromEntries(FRESHNESS.map((p) => [p, entry([], { loaded: [] })])) } };
  const head = { ...base, 'packages/arena-protocol/src/x.js': 'export const x = 1;\n' };
  const { chosen } = choose({ repo: repo({ base, head }), base: 'base', head: 'head', record, core: false });
  assert.deepEqual([...chosen.keys()].sort(), [...FRESHNESS, user].sort());
});

test('#7569: a record older than base follows the callers added since', () => {
  // at the record, give() did not call take(); at base it does, so give's test now runs take()
  const base = { ...BASE, ...change('return table[n]();', 'return take(table[n]());') };
  const head = { ...base, [`${S}/a.js`]: base[`${S}/a.js`].replace('n < MOST', 'n <= MOST') };
  const commits = repo({ rec: BASE, base, head });
  const { chosen } = choose({ repo: commits, base: 'base', head: 'head', record: { ...RECORD, commit: 'rec' }, core: false });
  assert.deepEqual([...chosen.keys()].sort(), [t('give'), t('take')]);
});

test('#7569: a record older than base takes no less than one made at base', () => {
  // no test ran idle(), so it takes every test that loaded its file, also when give() began to call it after the record
  const base = { ...BASE, ...change('return table[n]();', 'return idle() + table[n]();') };
  const head = { ...base, [`${S}/a.js`]: base[`${S}/a.js`].replace('return 0;', 'return 9;') };
  const commits = repo({ rec: BASE, base, head });
  const { chosen } = choose({ repo: commits, base: 'base', head: 'head', record: { ...RECORD, commit: 'rec' }, core: false });
  assert.deepEqual([...chosen.keys()].sort(), [t('give'), t('take')]);
});

test('#7569: the order puts the change first, then the most evidence a second, direct evidence counting most', () => {
  const base = { ...BASE, [t('far')]: `import '../src/b.js';`, [t('named')]: `import '../src/b.js'; // take`, [t('limits-unit')]: '' };
  const head = { ...base, ...change('n < MOST', 'n <= MOST'), [t('other')]: `// edited`, [`${S}/limits.js`]: `export const MOST = 6;\n` };
  const tests = { ...RECORD.tests, [t('far')]: entry(['take'], { s: 30 }), [t('named')]: entry(['take'], { s: 2 }), [t('limits-unit')]: entry(['take'], { s: 60 }), [t('words')]: entry([], { loaded: [], tree: true }) };
  const made = repo({ base, head }), record = { commit: 'base', tests };
  const { chosen, pr } = choose({ repo: made, base: 'base', head: 'head', record, core: false });
  const ranked = order(features({ repo: made, head: 'head', record, chosen, pr })).map((p) => p.slice(T.length + 1, -'.test.js'.length));
  // other: edited itself. take imports a changed file, words runs git over the tree, named mentions the changed function, limits-unit is
  // named after a changed file and takes a minute, far only ran the function.
  assert.deepEqual(ranked, ['other', 'take', 'words', 'named', 'limits-unit', 'far']);
});

test('#7569: a comparison of a changed bundle comes before the edited tests', () => {
  const none = { s: 1, self: false, lacks: false, compares: false, fresh: false, reads: false, imports: 0, stem: false, ran: 0, names: 0 };
  const found = new Map([['edited', { ...none, self: true, s: 90 }], ['evidence', { ...none, reads: true, ran: 1 }], ['bytes', { ...none, compares: true, s: 40 }]]);
  found.set('unrecorded', { ...none, lacks: true, s: null });
  assert.deepEqual(order(found), ['bytes', 'edited', 'unrecorded', 'evidence']);
});

test('#7569: a budget takes the best that fit and passes over what is too long', () => {
  const s = { a: 50, b: 40, c: 10 };
  assert.deepEqual(fit(['a', 'b', 'c', 'd'], 60, (x) => s[x]), ['a', 'c']);
  assert.deepEqual(fit(['a', 'b', 'c', 'd'], 100, (x) => s[x]), ['a', 'b', 'c']);
  const said = [], record = { repo: repo({ base: BASE, head: BASE }), resolve: (x) => x, out: () => {}, err: (x) => said.push(x) };
  for (const bad of [['base', 'head', '--budget', 'soon'], ['--all', '--budget', '5']]) assert.equal(main(bad, record), 2, bad.join(' '));
});

test('#7569: new files that only a tree-wide test would turn red take that test', () => {
  // the four changes of the review: a script and a tool that read an environment name, a symlink, an installer file with a missing import
  const record = { ...RECORD, tests: { ...RECORD.tests, [t('lister')]: entry([], { loaded: [], tree: true }) } };
  for (const path of ['tools/new-bench.sh', 'packages/arena-node/tools/new-bench.mjs', 'packages/arena-node/perf/data', 'packages/arena-installer/bin/new-tool.mjs']) {
    const head = { ...BASE, [t('lister')]: '', [path]: 'new' };
    const { chosen } = choose({ repo: repo({ base: { ...BASE, [t('lister')]: '' }, head }), base: 'base', head: 'head', record, core: false });
    assert.ok(chosen.has(t('lister')), path);
  }
});

test('#7569: a green entry that saw nothing counts as missing, and a test that cannot be recorded always runs', () => {
  const record = { ...RECORD, tests: { ...RECORD.tests, [t('give')]: entry([], { loaded: [] }), [t('take')]: entry([], { loaded: [], always: true }) } };
  assert.deepEqual(chosenFor(change('return 0;', 'return 9;', `${S}/a.js`), { record }).give, 'file not in the record');
  assert.equal(chosenFor({ [`${S}/page.html`]: '<p>two</p>' }, { record }).take, 'always: it cannot be recorded');
});

test('#7569: a record of another format is refused, and the time of a run stopped at the limit is no time', () => {
  const map = (format) => ({ format, commit: 'x', names: [], tests: { a: { s: 300.2, ok: false }, b: { s: 12, ok: true } } });
  assert.throws(() => unpack(map(2)), /format 2/);
  assert.deepEqual(Object.values(unpack(map(1))).map((x) => x.s), [null, 12]);
});

test('#7569: the core set is the cheapest tests that run half of the recorded functions, or the share asked', () => {
  const run = (s, from, to) => ({ s, fns: Array.from({ length: to - from }, (_, i) => `f${from + i}`) });
  const tests = { slowAll: run(100, 0, 20), half: run(1, 0, 10), rest: run(1, 10, 18), one: run(1, 18, 19), dup: run(1, 0, 5) };
  assert.deepEqual(coreSet(tests), ['half']);
  assert.deepEqual(coreSet(tests, 0.9), ['half', 'rest']);
});

/** The tool's command line on a made-up tree: its exit code, the files it prints and what it says. */
function run(files, ...argv) {
  const out = [], err = [];
  const tree = Object.fromEntries(files.map((f) => [f, '']));
  const code = main(argv, { repo: repo({ HEAD: tree }), resolve: (rev) => rev, out: (s) => out.push(s), err: (s) => err.push(s) });
  return { code, files: out.join('').split('\n').filter(Boolean), said: err.join('\n') };
}

test('#7569: a test file no suite runs makes every mode exit 1 and name it; retired tests and fixtures do not', () => {
  const stray = 'packages/arena-web/src/new.test.js';
  const quiet = ['packages/orange-pill-run/test/retired-4061/old.test.js', 'tools/test-tmp-fixtures/ends.test.mjs', t('take')];
  assert.deepEqual(orphans([...quiet, stray]), [stray]);
  for (const mode of ['--check', '--all']) {
    const ok = run(quiet, mode), red = run([...quiet, stray], mode);
    assert.deepEqual([ok.code, ok.files], [0, [t('take')]]);
    assert.equal(red.code, 1);
    assert.ok(red.said.includes(`${stray}: no suite runs this test file`), red.said);
  }
});

test('#7569: the full set splits by suite and shard, the speed guards apart', () => {
  const files = ['packages/arena-client/test/c.test.js', t('a'), t('b'), t('d'), t('audit-4688')];
  assert.deepEqual(run(files, '--all').files.length, 5);
  assert.deepEqual(run(files, '--all', '--suite', 'arena-node', '--shard', '0', '2').files, [t('a'), t('d')]);
  assert.deepEqual(run(files, '--all', '--suite', 'arena-node', '--shard', '1', '2').files, [t('b')]);
  assert.deepEqual(run(files, '--all', '--suite', 'perf').files, [t('audit-4688')]);
  assert.deepEqual(run(files, '--all', '--suite', 'arena-client').files, ['packages/arena-client/test/c.test.js']);
});

test('#7569: V8\'s ranges map to the function keys a diff names', () => {
  const source = 'class Pool { take() { return [1].map((x) => x); } }\nconst f = () => () => 2;\n';
  const byEnd = byEndOf(outline(source).fns);
  const key = (from, to) => keyOfRange(byEnd, source.indexOf(from), source.indexOf(to) + to.length);
  assert.equal(key('take()', '(x) => x); }'), 'Pool>take');
  assert.equal(key('(x) => x', '=> x'), 'Pool>take');
  assert.equal(key('() => () => 2', '=> 2'), 'f');
});

const PICK = [
  'export function pick(n) {',
  '  if (n < 0) return none();',
  '  if (n === 0) {',
  "    return 'zero';",
  '  }',
  '  return [n].map((x) => x > 9 ? big(x) : small(x));',
  '}',
].join('\n');
const blocksOfPick = (source) => blocksOf(source, ['pick']).get('pick').blocks;
const hashes = (source) => blocksOfPick(source).map((b) => b.hash);

test('#7569: a function\'s blocks keep their names across comments and moved lines, and a change renames one', () => {
  const was = hashes(PICK);
  assert.equal(new Set(was).size, was.length);
  assert.deepEqual(hashes(`\n// a note\n${PICK.replace('  if (n === 0)', '  // why\n  if (n === 0)')}`), was);
  const now = hashes(PICK.replace("'zero'", "'nought'"));
  assert.deepEqual([now.length, was.filter((x) => !now.includes(x)).length], [was.length, 1]);
  assert.equal(blocksOf(PICK, ['pick']).get('pick').lines, 7);
});

test('#7569: a block ran when the innermost of V8\'s ranges around it did', () => {
  const at = (text) => PICK.indexOf(text);
  // pick ran and left at the first return: what follows it, and the branches, did not
  const ranges = [{ startOffset: 0, endOffset: PICK.length, count: 1 }, { startOffset: at('if (n === 0)'), endOffset: PICK.length, count: 0 }];
  const ran = ranBlocks(ranges, blocksOfPick(PICK)).map((b) => b.line);
  assert.deepEqual([...new Set(ran)].sort(), [1, 2]);
});

const LONG = `export function pick(n) {\n  if (n < 0) return none();\n${'  n += 1;\n'.repeat(40)}  return n;\n}\nexport function short() { return 1; }`;
const ORDERS = 'packages/arena-node/src/order-batch.js';
const ran = (count, fn) => Object.fromEntries(Array.from({ length: count }, (_, i) => [t(`${fn}${i}`), { fns: [`${ORDERS}#${fn}`, `${S}/a.js#take`] }]));

test('#7569: the second pass takes the large functions of the order, key and settlement code that enough test files run, not too many', () => {
  const read = (path) => (path === ORDERS ? LONG : null);
  const plan = blockPlan({ ...ran(21, 'pick'), ...ran(21, 'short') }, read);
  assert.deepEqual([[...plan.targets], plan.files.length], [[[ORDERS, ['pick']]], 21]);
  for (const count of [20, 151]) assert.deepEqual(blockPlan(ran(count, 'pick'), read).files, [], `${count} runners`);
});

test('#7569: a block pass lays over the record whatever order the parts come in', () => {
  const whole = { s: 1, ok: true, lost: 0, fns: ['f'], loaded: [], reads: [], dirs: [] }, layer = { layer: true, coarse: false, blocks: ['f#1'] };
  const read = (tests) => unpack(pack('x', tests));
  const laid = overlay([read({ a: layer, gone: layer }), read({ a: whole, b: whole })]);
  assert.deepEqual([Object.keys(laid).sort(), laid.a.fns, laid.a.blocks, laid.b.blocks], [['a', 'b'], ['f'], ['f#1'], []]);
});

test('#7569: the order counts the tests that ran a changed block, and a block no test ran is said', () => {
  const file = `${S}/pick.js`, id = `${file}#pick`;
  const base = { ...BASE, [file]: PICK };
  const [body, , , zero] = blocksOfPick(PICK);
  const has = (...list) => entry([], { fns: [id], loaded: [file], blocks: list.map((b) => `${id}#${b.hash}`) });
  const record = { commit: 'base', tests: { [t('take')]: has(body), [t('give')]: has(body, zero) } };
  const rank = (from, to) => {
    const said = [], head = { ...base, [file]: PICK.replace(from, to) };
    const made = repo({ base, head });
    const { chosen, pr } = choose({ repo: made, base: 'base', head: 'head', record, core: false });
    const found = features({ repo: made, head: 'head', record, chosen, pr, note: (line) => said.push(line) });
    return { said, take: found.get(t('take')).ran, give: found.get(t('give')).ran };
  };
  assert.deepEqual(rank("'zero'", "'nought'"), { said: [], take: 0, give: 1 });
  // no test ran the branch for large numbers: said, and both count as before
  assert.deepEqual(rank('big(x)', 'huge(x)'), { said: [`${file}:6 in pick: no test runs this line`], take: 0.5, give: 0.5 });
});

test('#7569: a file a test leaves among the coverage files is not read as coverage', () => {
  const work = mkdtempSync(join(tmpdir(), 'affected-cov-'));
  for (const d of ['cov', 'log']) mkdirSync(join(work, d));
  writeFileSync(join(work, 'cov', 'blwp-page-slices-1-0.json'), '{"url":"file:///x","pieces":[]}');
  writeFileSync(join(work, 'cov', 'coverage-7-1-0.json'), '{"result":[]}');
  writeFileSync(join(work, 'log', '7.log'), 'S\nR data.txt\n');
  const { reads, lost } = collect(join(work, 'cov'), join(work, 'log'));
  assert.deepEqual([[...reads], lost], [['data.txt'], 0]);
});

test('#7569: every way of starting a program over the tree marks the test, a program elsewhere does not', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'affected-tree-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'affected-outside-')));
  for (const d of ['tools', 'cov']) mkdirSync(join(root, d));
  copyFileSync(new URL('../../../tools/affected-record-hook.mjs', import.meta.url), join(root, 'tools/hook.mjs'));
  const env = { ...process.env, NODE_V8_COVERAGE: join(root, 'cov'), NODE_OPTIONS: `--import=${pathToFileURL(join(root, 'tools/hook.mjs'))}` };
  delete env.NODE_TEST_CONTEXT;
  const cases = {
    [`execFileSync('git', ['--version'])`]: true,
    [`execSync('true')`]: true,
    [`spawnSync('sh', ['-c', 'ls ${JSON.stringify(root)}'], { cwd: ${JSON.stringify(outside)} })`]: true,
    [`execFileSync('git', ['--version'], { cwd: ${JSON.stringify(outside)} })`]: false,
    [`spawnSync(process.execPath, ['-e', '0'])`]: false,
  };
  Object.entries(cases).forEach(([call, marks], i) => {
    const log = join(root, `log${i}`);
    mkdirSync(log);
    writeFileSync(join(root, `${i}.mjs`), `import { execFileSync, execSync, spawnSync } from 'node:child_process';\n${call};`);
    const run = spawnSync(process.execPath, [`${i}.mjs`], { cwd: root, env: { ...env, ARENA_RECORD: log }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(run.status, 0, run.stderr);
    const noted = readdirSync(log).flatMap((f) => readFileSync(join(log, f), 'utf8').split('\n'));
    assert.equal(noted.includes('T'), marks, `${call} noted ${noted}`);
  });
});

test('#7569: the hook records a killed child and a worker with no environment, and a read of text but not a load', () => {
  // the tree itself lies under a .affected/ folder, as a scratch checkout for a record does
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'affected-hook-'))), '.affected/tree');
  for (const d of ['tools', 'cov', 'log', 'scratch-log', '.affected/t']) mkdirSync(join(root, d), { recursive: true });
  copyFileSync(new URL('../../../tools/affected-record-hook.mjs', import.meta.url), join(root, 'tools/hook.mjs'));
  writeFileSync(join(root, 'child.mjs'), `export function inChild() {}\ninChild();\nprocess.stdout.write('ready');\nsetInterval(() => {}, 1000);\n`);
  writeFileSync(join(root, 'worker.mjs'), `export function inWorker() {}\ninWorker();\n`);
  writeFileSync(join(root, 'data.txt'), 'data');
  writeFileSync(join(root, 'text.js'), '// read as text');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(root, 'sub/tool.py'), '');
  writeFileSync(join(root, 'main.mjs'), `
    import { spawn, spawnSync } from 'node:child_process';
    import { Worker } from 'node:worker_threads';
    import { readFileSync } from 'node:fs';
    readFileSync(new URL('./data.txt', import.meta.url));
    readFileSync(new URL('./text.js', import.meta.url));
    spawnSync('python3', ['tool.py'], { cwd: new URL('./sub', import.meta.url) });
    await new Promise((done) => new Worker(new URL('./worker.mjs', import.meta.url), { env: {} }).on('exit', done));
    const child = spawn(process.execPath, [new URL('./child.mjs', import.meta.url).pathname], { env: {}, stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout.once('data', () => child.kill('SIGTERM'));
    child.on('exit', (code, signal) => process.stdout.write(String(signal)));`);
  const env = { ...process.env, NODE_V8_COVERAGE: join(root, 'cov'), ARENA_RECORD: join(root, 'log'), NODE_OPTIONS: `--import=${pathToFileURL(join(root, 'tools/hook.mjs'))}` };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [join(root, 'main.mjs')], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.stdout, 'SIGTERM', run.stderr);   // the signal still ends the child as it did
  const ran = readdirSync(join(root, 'cov')).flatMap((f) => JSON.parse(readFileSync(join(root, 'cov', f), 'utf8')).result)
    .flatMap((s) => (s.url.startsWith(pathToFileURL(root).href) ? s.functions.filter((x) => x.ranges[0].count).map((x) => x.functionName) : []));
  for (const fn of ['inWorker', 'inChild']) assert.ok(ran.includes(fn), `${fn} is missing from ${ran}`);
  const noted = readdirSync(join(root, 'log')).flatMap((f) => readFileSync(join(root, 'log', f), 'utf8').split('\n'));
  // a read at the top of a module counts, of a source too; a script is found in the folder it is started in, and python marks the test
  for (const line of ['R data.txt', 'R text.js', 'R sub/tool.py', 'T']) assert.ok(noted.includes(line), `${line} is missing from ${noted}`);
  assert.ok(!noted.includes('R worker.mjs') && !noted.includes('R main.mjs'), `a module load counted as a read: ${noted}`);
  // python in the run's own temporary folders does not work over the tree
  writeFileSync(join(root, 'scratch.mjs'), `import { spawnSync } from 'node:child_process'; spawnSync('python3', ['-c', ''], { cwd: '.affected/t' });`);
  spawnSync(process.execPath, ['scratch.mjs'], { cwd: root, env: { ...env, ARENA_RECORD: join(root, 'scratch-log') }, timeout: 30_000 });
  const scratch = readdirSync(join(root, 'scratch-log')).flatMap((f) => readFileSync(join(root, 'scratch-log', f), 'utf8').split('\n'));
  assert.ok(scratch.includes('S') && !scratch.includes('T'), `the scratch run noted ${scratch}`);
});
