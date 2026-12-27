// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7569: which test files a change can reach (tools/affected-files.mjs). A made-up repository of a few files, read as git would hand it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALWAYS, BUILT, STARTS, choose, isRead, sideFrom, wordsOf } from '../../../tools/affected-files.mjs';

const N = 'packages/arena-node', W = 'packages/arena-web', C = 'packages/arena-client';
const FILES = {
  [`${N}/src/money.js`]: "export const pay = 1;",
  [`${N}/src/server.js`]: "import { pay } from './money.js'; import { readdirSync } from 'node:fs'; readdirSync('..'); readdirSync('../test/x'); new Worker(new URL('./worker.js', import.meta.url));",
  [`${N}/src/worker.js`]: "it isn't a module that parses {",
  [`${N}/src/lonely.js`]: "export const x = 1;",
  [`${N}/src/wizard.js`]: "start(join(BIN, 'keeper.mjs')); see('money.test.js', '../test/fixture.js');",
  [`${N}/bin/keeper.mjs`]: "import '../src/money.js';",
  [`${N}/tools/run.mjs`]: "import '../src/money.js';",
  [`${N}/test/fixture.js`]: "export * from '../src/server.js';",
  [`${N}/test/server.test.js`]: "import './fixture.js';",
  [`${N}/test/money.test.js`]: "const { pay } = await import('../src/money.js');",
  [`${N}/test/tool.test.js`]: "execFile('node', [join(HERE, '..', 'tools', 'run.mjs')]);",
  [`${N}/test/folder.test.js`]: "import { readdirSync } from 'node:fs'; readdirSync(join(HERE, '../pages'));",
  [`${N}/test/repo.test.js`]: "for (const f of readdirSync(join(HERE, '../../..'))) check(f);",
  [`${N}/test/none.test.js`]: "// src/money.js is only talked about here",
  [`${N}/pages/index.html`]: '<script src="page.js"></script>',
  [`${N}/pages/page.js`]: 'draw();',
  [`${N}/test/page.test.js`]: "readFileSync(join(HERE, '../pages/index.html'));",
  [`${N}/test/wizard.test.js`]: "import '../src/wizard.js';",
  [`${W}/src/owner/Panel.jsx`]: "import { rows } from './rows.js'; export const Panel = () => <p title=\"x\">{rows}</p>;",
  [`${W}/src/owner/rows.js`]: 'export const rows = 1;',
  [`${W}/tools/build.mjs`]: "build({ entryPoints: [join(root, 'src/owner/Panel.jsx')], outfile: join(root, 'dist/test/panel.mjs') });",
  [`${W}/test/panel.test.mjs`]: "const { Panel } = await import('../dist/test/panel.mjs');",
  [`${W}/dist/owner.js`]: 'built',
  [`${W}/test/names-it.test.mjs`]: "assert.match(text, /x/, 'started.js');",
  [`${C}/src/client.js`]: 'export const client = 1;',
  [`${C}/tools/bundle.js`]: "walk(SRC + 'client.js');",
  [`${C}/test/bundle.test.js`]: "readFileSync(new URL('../dist/arena-client.js', import.meta.url));",
  [`${N}/tools/start.sh`]: 'exec node src/started.js',
  [`${N}/src/started.js`]: 'listen();',
  [`${N}/test/start.test.js`]: "spawn('sh', [join(HERE, '../tools/start.sh')]);",
  [`${N}/src/run.js`]: 'main();',
  [`${C}/brand/icon.svg`]: '',
  'packages/orange-pill-run/app.json': '{ "registrations": ["plugin/opr-v1.js"] }',
  'packages/orange-pill-run/plugin/opr-v1.js': 'export const GAME = 1;',
  'packages/arena-installer/src/apps.js': 'load(join(dir, name));',
  'packages/arena-installer/test/apps.test.js': "import '../src/apps.js';",
  [`${C}/test/plain.test.js`]: 'check();',
  [`${N}/test/icons.test.js`]: 'readFileSync(new URL(`../../arena-client/brand/${name}.svg`, import.meta.url));',
  'packages/arena-installer/src/service.js': 'unit(`WorkingDirectory=${release}`);',
  'packages/arena-installer/test/service.test.js': "import '../src/service.js';",
  [`${N}/src/core-hash.js`]: "import './core-nest.js';",
  [`${N}/src/core-nest.js`]: 'export const nest = 1;',
  [`${N}/test/core-hash.test.js`]: "import '../src/core-hash.js';",
  'packages/arena-sdk/src/core-hash.js': "export * from '../../arena-node/src/core-hash.js';",
  [`${N}/test/serves-built.test.js`]: "readFileSync(join(HERE, '../../arena-web/dist/owner.js'));",
  [`${N}/src/sums.js`]: "export const core = coreOf(new URL('../sim/', import.meta.url));",
  [`${N}/sim/road.js`]: 'export const road = 1;',
  [`${N}/test/sums.test.js`]: "import '../src/sums.js'; import '../sim/road.js';",
  [`${N}/test/hosted.test.js`]: "import '../src/sums.js';",
  'docs/guide.md': '',
  'packages/arena-protocol/src/hash.js': '',
  '.github/workflows/ci.yml': '',
};
const sideOf = (files) => sideFrom(Object.keys(files), new Map(Object.keys(files).filter(isRead).map((p) => [p, wordsOf(p, files[p])])));
const chosen = (changed, base = FILES, head = FILES) => { const got = choose(changed, [sideOf(base), sideOf(head)]); return got.all ?? [...got.tests.keys()].map((p) => p.split('/').pop().replace(/\.test\.m?js$/, '')).sort(); };

test('a change takes the tests that load it, through others too, that import it later, or that name the tool that does', () => {
  assert.deepEqual(chosen([`${N}/src/money.js`]), ['money', 'repo', 'server', 'tool', 'wizard']);
  assert.deepEqual(chosen([`${N}/bin/keeper.mjs`]), ['repo', 'wizard'], 'a file of the package named by its last part');
  assert.deepEqual(chosen([`${N}/src/run.js`]), ['repo', 'service'], 'the installer starts it under a name put together at run time');
  for (const p of ['app.json', 'plugin/opr-v1.js']) assert.deepEqual(chosen([`packages/orange-pill-run/${p}`]), ['apps', 'repo'], 'what an app registers');
  assert.deepEqual(chosen([`${N}/src/started.js`]), ['names-it', 'repo', 'start'], 'a shell script starts it, and a test of another package names its last part');
  assert.deepEqual(chosen([`${N}/pages/page.js`]), ['folder', 'page', 'repo'], 'a script its page names');
  assert.deepEqual(chosen([`${N}/src/worker.js`]), ['repo', 'server'], 'a worker named by its URL');
  assert.deepEqual(chosen([`${N}/test/fixture.js`]), ['repo', 'server'], 'a helper of the tests, although the wizard names it');
  assert.deepEqual(chosen([`${N}/test/money.test.js`]), ['money', 'repo'], 'a test alone, although the server lists a folder of the tests and the wizard names one');
});

test('a test that lists a folder takes a change in it; one that lists the repository takes every change', () => {
  assert.deepEqual(chosen([`${N}/pages/index.html`]), ['folder', 'page', 'repo']);
  assert.deepEqual(chosen([`${C}/brand/icon.svg`]), ['bundle', 'icons', 'plain', 'repo'], 'a data file: the tests of its package, and one that puts its name together');
  assert.deepEqual(chosen([`${N}/sim/road.js`]), ['hosted', 'repo', 'sums'], 'product code hands the folder to code that lists it');
  assert.deepEqual(chosen(['docs/guide.md']), ['repo'], 'prose no test leads to');
});

test('a test that loads what its package builds first takes a change of the source and of the build script', () => {
  for (const p of ['src/owner/Panel.jsx', 'src/owner/rows.js', 'tools/build.mjs']) assert.deepEqual(chosen([`${W}/${p}`]), ['panel', 'repo'], p);
  assert.deepEqual(chosen([`${C}/src/client.js`]), ['bundle', 'repo']);
  assert.deepEqual(chosen([`${W}/dist/owner.js`]), ['repo', 'serves-built'], 'another package loads the built file git has');
});

test('a file taken away is followed by the side that had it, and a test taken away is not chosen', () => {
  const head = Object.fromEntries(Object.entries(FILES).filter(([p]) => p !== `${N}/src/money.js` && p !== `${N}/test/money.test.js`));
  assert.deepEqual(chosen([`${N}/src/money.js`, `${N}/test/money.test.js`], FILES, head), ['repo', 'server', 'tool', 'wizard']);
});

test('everything runs for CI, a lock file, the test tools, the protocol package, what the games load, and code that no test leads to', () => {
  for (const [path, why] of [['.github/workflows/ci.yml', /^CI: /], ...['package-lock', 'package', 'apps.lock'].map((n) => [`${W}/${n}.json`, /^a lock file: /]),
    ...['test-tmp', 'test-keep-alive', 'fetch-apps', 'affected-files', 'same-tree', 'new-reds'].map((n) => [`tools/${n}.mjs`, /^the test tools: /]), [`${N}/test/perf-guards.mjs`, /^the test tools: /], [`${N}/test/timings.json`, /^the test tools: /],
    ['packages/arena-protocol/src/hash.js', /^the protocol package: /], ...['packages/arena-sdk/src/core-hash.js', `${N}/src/core-hash.js`, `${N}/src/core-nest.js`].map((p) => [p, /^the games load /]), [`${N}/src/lonely.js`, /^no test leads to /]]) assert.match(chosen([path, 'docs/guide.md']), why);
});

test('a code file that only a test listing its folder reads counts as code no test leads to', () => {
  assert.match(chosen([`${N}/pages/new.js`], FILES, { ...FILES, [`${N}/pages/new.js`]: '' }), /^no test leads to /);
});

test('the command reads both commits from git', () => {
  const at = mkdtempSync(join(tmpdir(), 'affected-files-')), git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...a], { cwd: at, encoding: 'utf8' });
  const write = (files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(at, p)), { recursive: true }); writeFileSync(join(at, p), text); } git('add', '-A'); git('commit', '-qm', 'x'); };
  git('init', '-q');
  write({ ...FILES, ...Object.fromEntries(ALWAYS.map((p) => [p, ''])) });
  write({ [`${N}/src/money.js`]: 'export const pay = 2;' });
  const run = () => execFileSync(process.execPath, [fileURLToPath(new URL('../../../tools/affected-files.mjs', import.meta.url)), 'HEAD^', 'HEAD'], { cwd: at, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n');
  const tests = (...names) => [...ALWAYS, ...names.map((n) => `${N}/test/${n}.test.js`)].sort();
  assert.deepEqual(run(), tests('money', 'repo', 'server', 'tool', 'wizard'));
  git('mv', `${N}/pages/page.js`, `${N}/src/drawn.js`); write({ [`${N}/test/drawn.test.js`]: "import '../src/drawn.js';" });
  assert.deepEqual(run(), tests('drawn', 'folder', 'page', 'repo'), 'a renamed file is followed by its old name too');
});

test('every file the tool names in its tables exists', () => {
  for (const p of [...ALWAYS, ...[BUILT, STARTS].flatMap((t) => Object.values(t).flat()), ...Object.keys(STARTS)]) assert.ok(existsSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url))), p);
});
