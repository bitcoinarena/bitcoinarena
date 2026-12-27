// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO GAME CORE IS A SCRIPT OF THE PAGE (kanban #5990): 550 KB came with every lobby's start and no tile needs one. Every place of the page that
// runs a core, and how it gets it now: a join of an in-page run and a run kept over a reload (the join, by the round's hash), and Unity's start -
// its menu and practice are made on window.BLWP - (the default core first). A replay is the node's own page, with its own cores.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const UI = new URL('../../../src/arena-ui/', import.meta.url);
const HTML = readFileSync(new URL('index.html', UI), 'utf8');
const block = () => [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((c) => c.includes('window.ARENA_CORE_DEFAULT = '));

/** The page's core block in a window of its own: the files it asks for, and the price wrapper it calls. */
function page({ broken = false } = {}) {
  const asked = [], wrapped = [];
  const window = { console: { log() {}, error() {} }, TextDecoder, crypto: webcrypto, ARENA_PRICES: { wrap: (c) => wrapped.push(c) },
    fetch: async (f) => { asked.push(f); if (broken) return { ok: false, status: 503 }; const b = readFileSync(new URL(f.replace(/^legacy\//, ''), UI)); return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; } };
  window.window = window;
  const ctx = vm.createContext(window);
  vm.runInContext(block(), ctx);
  return { window, ctx, asked, wrapped };
}
const unity = (p) => {
  const from = HTML.indexOf('    (function () {\n      var start = window.ARENA_START_UNITY;');
  assert.ok(from > 0, 'the page holds Unity back for its core');
  const started = [];
  p.window.ARENA_START_UNITY = () => started.push(p.window.BLWP);
  p.window.document = { getElementById: () => null };
  vm.runInContext(HTML.slice(from, HTML.indexOf('    })();\n', from) + 9), p.ctx);
  return started;
};

test('the lobby\'s start loads no core and no script tag names one', () => {
  assert.doesNotMatch(HTML, /<script[^>]*src="legacy\/(blwp-core|core-)/);
  assert.deepEqual(page().asked, []);
});

test('every core the page names is pinned to the file it carries', () => {
  const { window } = page();
  const files = Object.values(window.ARENA_CORE_FILES);
  assert.equal(files.length, 9);
  for (const f of files) assert.equal(f.sha256, createHash('sha256').update(readFileSync(new URL(f.file.replace(/^legacy\//, ''), UI))).digest('hex'), f.file);
});

test('Unity\'s start - practice and the menu\'s world - waits for the default core, on window.BLWP and under the price wrapper', async () => {
  const p = page(), started = unity(p);
  await p.window.ARENA_START_UNITY();
  assert.deepEqual(p.asked, ['legacy/blwp-core.js']);
  assert.equal(started.length, 1); assert.ok(started[0] && typeof started[0].init === 'function');
  assert.equal(started[0], p.window.ARENA_CORES[p.window.ARENA_CORE_DEFAULT]);
  assert.deepEqual(p.wrapped, [started[0]]);
  const q = page({ broken: true }), none = unity(q);
  await q.window.ARENA_START_UNITY();
  assert.deepEqual(none, [], 'no core, no start');
});

test('a join of an in-page run, and a run kept over a reload, fetch the round\'s core by its hash before taking it', async () => {
  const p = page(), old = '2069b4c2ab39466c79000aac1b091c75b066b814a0952f8037011691538a774e';
  assert.equal(p.window.ARENA_USE_CORE(old).ok, false, 'not there before it is asked');
  assert.equal((await p.window.ARENA_LOAD_CORE(old)).ok, true);
  assert.deepEqual(p.asked, ['legacy/blwp-core-2069b4c2.js']);
  assert.equal(p.window.ARENA_USE_CORE(old).ok, true);
  // the join: the load stands right before the core is taken, under the same conditions; a kept run (ARENA_RESUME) is set further down the same join
  const load = HTML.indexOf('await window.ARENA_LOAD_CORE(ARENACLIENT.roundCoreHex(named.round));\n        const core = window.ARENA_USE_CORE');
  assert.ok(load > 0);
  assert.ok(HTML.indexOf('window.ARENA_RESUME = { roundIdHex: named.roundIdHex', load) > load);
});

test('a replay opens the node\'s own replay page: no core of this page', () => {
  const a = HTML.indexOf('      const openReplay = (r) => async () => {'), b = HTML.indexOf('window.ARENA_HISTORY_REPLAY = link.url;', a);
  assert.ok(a > 0 && b > a);
  assert.doesNotMatch(HTML.slice(a, b), /ARENA_CORES|ARENA_USE_CORE|BLWP\b/);
  assert.match(HTML.slice(a, b), /replayLinkFor/);
});
