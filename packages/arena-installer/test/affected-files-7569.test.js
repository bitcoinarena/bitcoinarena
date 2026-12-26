// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7569: which test files a change can reach (tools/affected-files.mjs). A made-up repository of a few files, read as git would hand it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALWAYS, choose, reached, treeOf, usersOf, usesOf, wordsOf } from '../../../tools/affected-files.mjs';

const N = 'packages/arena-node';
const FILES = {
  [`${N}/src/money.js`]: "export const pay = 1;",
  [`${N}/src/server.js`]: "import { pay } from './money.js'; import { readdirSync } from 'node:fs'; readdirSync('..'); readdirSync('../test/x'); new Worker(new URL('./worker.js', import.meta.url));",
  [`${N}/src/worker.js`]: "it isn't a module that parses {",
  [`${N}/src/lonely.js`]: "export const x = 1;",
  [`${N}/tools/run.mjs`]: "import '../src/money.js';",
  [`${N}/test/fixture.js`]: "export * from '../src/server.js';",
  [`${N}/test/server.test.js`]: "import './fixture.js';",
  [`${N}/test/money.test.js`]: "const { pay } = await import('../src/money.js');",
  [`${N}/test/tool.test.js`]: "execFile('node', [join(HERE, '..', 'tools', 'run.mjs')]);",
  [`${N}/test/folder.test.js`]: "import { readdirSync } from 'node:fs'; readdirSync(join(HERE, '../pages'));",
  [`${N}/test/repo.test.js`]: "for (const f of readdirSync(join(HERE, '../../..'))) check(f);",
  [`${N}/test/none.test.js`]: "// src/money.js is only talked about here",
  [`${N}/pages/index.html`]: '',
  'docs/guide.md': '',
  'packages/arena-protocol/src/hash.js': '',
  '.github/workflows/ci.yml': '',
};
const sideOf = (files) => {
  const paths = Object.keys(files), tree = treeOf(paths), words = new Map(paths.filter((p) => /\.m?js$/.test(p)).map((p) => [p, wordsOf(p, files[p])]));
  const users = usersOf(new Map([...words].map(([p, w]) => [p, usesOf(p, w, tree)])));
  return { paths, users, whole: new Set([...words].filter(([, w]) => w.whole).flatMap(([p]) => [...reached(p, users)])) };
};
const chosen = (changed, base = FILES, head = FILES) => { const got = choose(changed, [sideOf(base), sideOf(head)]); return got.all ?? [...got.tests.keys()].map((p) => p.split('/').pop().replace('.test.js', '')).sort(); };

test('a change takes the tests that load it, through others too, that import it later, or that name the tool that does', () => {
  assert.deepEqual(chosen([`${N}/src/money.js`]), ['money', 'repo', 'server', 'tool']);
  assert.deepEqual(chosen([`${N}/src/worker.js`]), ['repo', 'server'], 'a worker named by its URL');
  assert.deepEqual(chosen([`${N}/test/money.test.js`]), ['money', 'repo'], 'a test alone, although the server lists a folder of the tests');
});

test('a test that lists a folder takes a change in it; one that lists the repository takes every change', () => {
  assert.deepEqual(chosen([`${N}/pages/index.html`]), ['folder', 'repo']);
  assert.deepEqual(chosen(['docs/guide.md']), ['repo'], 'prose no test leads to');
});

test('a file taken away is followed by the side that had it, and a test taken away is not chosen', () => {
  const head = Object.fromEntries(Object.entries(FILES).filter(([p]) => p !== `${N}/src/money.js` && p !== `${N}/test/money.test.js`));
  assert.deepEqual(chosen([`${N}/src/money.js`, `${N}/test/money.test.js`], FILES, head), ['repo', 'server', 'tool']);
});

test('everything runs for CI, a lock file, the test tools, the protocol package, and code that no test leads to', () => {
  for (const [path, why] of [['.github/workflows/ci.yml', /^CI: /], ['packages/arena-web/package-lock.json', /^a lock file: /], ['tools/test-tmp.mjs', /^the test tools: /], [`${N}/test/timings.json`, /^the test tools: /],
    ['packages/arena-protocol/src/hash.js', /^the protocol package: /], [`${N}/src/lonely.js`, /^no test leads to /]]) assert.match(chosen([path, 'docs/guide.md']), why);
});

test('the tests named as always run exist', () => {
  for (const p of ALWAYS) assert.ok(existsSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url))), p);
});
