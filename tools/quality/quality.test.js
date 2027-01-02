// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { included, lint, ranges } from './rules.js';

const rules = (text, changed, file = 'packages/arena-node/test/example.test.js') =>
  lint(file, text, changed).map((m) => m.ruleId);

test('new files and added lines catch correctness errors without imposing style', () => {
  assert.deepEqual(rules('unknown()'), ['no-undef']);
  assert.deepEqual(rules('function f() { return 1; f(); }'), ['no-unreachable']);
  assert.deepEqual(rules('const n = 0; if (n === n) {}'), ['no-self-compare']);
  assert.deepEqual(rules('if ([] === null) {}'), ['no-constant-binary-expression']);
  assert.deepEqual(rules('const n=1; console.log(n)'), []);
});

test('zero-context hunks skip old findings and deletion-only hunks', () => {
  const changed = ranges('@@ -1 +2 @@\n@@ -3 +3,0 @@\n@@ -5,0 +5,2 @@ function x()');
  assert.deepEqual(changed, [[2, 3], [5, 7]]);
  const code = 'legacy();\nnewBug();\nlegacy();\nlegacy();\nx();\ny();\nlegacy();';
  assert.deepEqual(lint('tools/x.js', code, changed).map((m) => m.line), [2, 5, 6]);
  assert.ok(lint('tools/x.js', 'function f() {', [])[0].fatal);
});

test('fixed waits and direct clock bounds fail only in tests', () => {
  const wait = 'await new Promise(resolve => setTimeout(resolve, 300));';
  assert.deepEqual(rules(wait), ['arena/timing']);
  assert.deepEqual(rules('await new Promise(r => { setTimeout(r, 300); });'), ['arena/timing']);
  assert.deepEqual(rules('import assert from "node:assert"; const start = 1; assert(900 > performance.now() - start);'), ['arena/timing']);
  assert.deepEqual(rules(wait, null, 'packages/arena-node/src/job.js'), []);
  assert.deepEqual(rules('const sleep = () => {}; await sleep(1_000);'), ['arena/timing']);
  assert.deepEqual(rules('const wait = () => {}; await wait(299);'), []);
  assert.deepEqual(rules('const wait = () => {}; await wait("ready");'), []);
  assert.deepEqual(rules('import assert from "node:assert"; const start = 1; assert.ok(Date.now() - start < 900);'), ['arena/timing']);
  assert.deepEqual(rules('const text = "await sleep(300)"; // await wait(500)'), []);
  assert.deepEqual(rules('await new Promise(r =>\n  setTimeout(r, 300));', [[2, 3]]), ['arena/timing']);
});

test('browser globals stay scoped to the page and the Playwright helper', () => {
  const page = 'document.title = location.href;';
  assert.deepEqual(rules(page, null, 'src/arena-ui/site-chrome.js'), []);
  for (const file of ['packages/arena-node/tools/compat-extension.mjs', 'packages/arena-node/tools/browser-check/page.mjs',
    'tools/release/verify-login-chrome.mjs', 'tools/hosted-games/client.mjs', 'tools/hosted-nextblock/main.js', 'tools/playtest/run.js']) {
    assert.deepEqual(rules(page + ' process.cwd();', null, file), []);
  }
  assert.deepEqual(rules(page, null, 'packages/arena-node/src/job.js'), ['no-undef', 'no-undef']);
});

test('a documented timing exception applies to one line', () => {
  const example = 'const sleep = () => {};\n// arena-timing: measures a real deadline\nawait sleep(600);\nawait sleep(700);';
  assert.deepEqual(rules(example), ['arena/timing']);
});

test('skip built assets but lint their sources and page scripts', () => {
  for (const path of ['site-react.js', 'arena-react.js', 'health/react.js', 'proposals/react.js', 'offline/react.js', 'arena-client.js']) {
    assert.equal(included('src/arena-ui/' + path), false, path);
  }
  assert.equal(included('packages/arena-node/src/vendor/acorn.mjs'), false);
  assert.equal(included('tools/hosted-games/lib/arena-client.js'), false);
  const view = 'packages/arena-web/src/site/View.jsx';
  assert.equal(included(view), true);
  assert.deepEqual(rules('export const view = <p>{missing}</p>;', null, view), ['no-undef']);
  assert.equal(included('src/arena-ui/health/network.js'), true);
});

test('only the agreed rules run and timing exceptions require a reason', () => {
  assert.deepEqual(rules('const x = { a: 1, a: 2 };'), ['no-dupe-keys']);
  assert.deepEqual(rules('switch (0) { case 1: break; case 1: break; }'), ['no-duplicate-case']);
  assert.deepEqual(rules('const n = 1; n = 2;'), ['no-const-assign']);
  assert.deepEqual(rules('new Promise(async () => {});'), ['no-async-promise-executor']);
  assert.deepEqual(rules('if (Date.now() === NaN) {}'), ['use-isnan']);
  assert.deepEqual(rules('/* eslint no-unused-vars: "error" */ const unused=0'), []);
  assert.deepEqual(rules('/* eslint-disable */ unknown()'), ['no-undef']);
  assert.deepEqual(rules('// arena-timing:   \nawait setTimeout(300);'), ['arena/timing']);
  assert.deepEqual(rules('// arena-timing: real timeout boundary\nawait sleep(300);'), ['no-undef']);
});
