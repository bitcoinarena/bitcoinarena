// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE CARRIES TWO CORES AND THE ROUND SAYS WHICH (2026-10-04, path A): 2069b4c2 for every round published
// before C became the bed fill and T sank from 20 s, the current core for every round after. The page's own script, run
// over its two bundles: the round's hash picks the core under Unity's state and the global the jslib's init reads, and a
// hash the page carries no core for is refused. The bundles are the ones the cores hash to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { coreHashHex } from '../../nextblock/tools/hash-core.js';
import { TRUCK_68E2_HASH } from '../../nextblock/plugin/truck-cores.js';   // the truck versions 1-4 name (kanban #523: the tree now builds a5c5766a)

const T = new URL('../../../src/arena-ui/', import.meta.url);
const html = readFileSync(new URL('index.html', T), 'utf8');
const OLD = '2069b4c2ab39466c79000aac1b091c75b066b814a0952f8037011691538a774e';
const DE2F = 'de2f263da7ddf892699713ccd43041fb2ea881df9994fbe9f32581904e32e6c8';
// 7e2123d1, the core before 68e2b3d6: §4.11's objectives from the relief; kept beside it for its rounds
const S7E = '7e2123d1990d1443fcac12dc6c7575059935d89d794822bc69c67b184870ce20';
const NEW = TRUCK_68E2_HASH;
const FROZEN = new URL('../../nextblock/frozen/2069b4c2', import.meta.url).pathname;

async function page() {
  // the page's own core block, run as the page runs it; the cores are legacy clients under legacy/ on the site (kanban #3996 ruling 12080 Q1),
  // src/arena-ui holds them at its root. No core is a script of the page (kanban #5990): each is fetched by its hash and checked
  const window = { console: { log() {} }, TextDecoder, crypto: webcrypto,
    fetch: async (f) => ({ ok: true, arrayBuffer: async () => { const b = readFileSync(new URL(f.replace(/^legacy\//, ''), T)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } }) };
  window.window = window;
  const ctx = vm.createContext(window);
  const block = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((c) => c.includes('window.ARENA_CORE_DEFAULT = '));
  vm.runInContext(block, ctx);
  for (const hex of [OLD, DE2F, S7E]) assert.equal((await window.ARENA_LOAD_CORE(hex)).ok, true, hex.slice(0, 8));
  assert.equal((await window.ARENA_DEFAULT_CORE()).ok, true);
  return window;
}

test('the page names the current core as its default, and both bundles are the cores their hashes name', () => {
  assert.ok(html.includes(`window.ARENA_CORE_DEFAULT = '${NEW}'`), `the page's default is not the core this tree hashes to (${NEW.slice(0, 16)})`);
  assert.equal(coreHashHex(FROZEN), OLD, 'core/frozen/2069b4c2 is not 2069b4c2');
  assert.equal(readFileSync(new URL('blwp-core.js', T), 'utf8'), readFileSync(new URL('../../nextblock/dist/blwp-core.js', import.meta.url), 'utf8'),
    'the page carries a stale current core');
  assert.equal(readFileSync(new URL('blwp-core-2069b4c2.js', T), 'utf8'), readFileSync(new URL('../../nextblock/dist/blwp-core-2069b4c2.js', import.meta.url), 'utf8'),
    'the page carries another 2069b4c2 bundle than the one built from its frozen source');
});

test('the round\'s hash picks its core: under Unity\'s state and as the global the jslib reads; an unknown one is refused', async () => {
  const w = await page();
  const cores = w.ARENA_CORES;
  assert.deepEqual(Object.keys(cores).sort(), [OLD, DE2F, S7E, NEW].sort());
  assert.equal(readFileSync(new URL('blwp-core-7e2123d1.js', T), 'utf8'), readFileSync(new URL('../../nextblock/dist/blwp-core-7e2123d1.js', import.meta.url), 'utf8'),
    'the page carries another 7e2123d1 bundle');
  assert.equal(coreHashHex(new URL('../../nextblock/frozen/7e2123d1', import.meta.url).pathname), S7E, 'core/frozen/7e2123d1 is not 7e2123d1');
  assert.notEqual(cores[S7E], cores[NEW]);
  assert.equal(readFileSync(new URL('blwp-core-de2f263d.js', T), 'utf8'), readFileSync(new URL('../../nextblock/dist/blwp-core-de2f263d.js', import.meta.url), 'utf8'),
    'the page carries another de2f263d bundle');
  assert.notEqual(cores[OLD], cores[NEW]);
  // the two really differ where the rule moved: an empty bed is 0 on the new core, 0.7 on 2069b4c2
  const fresh = (c) => c.init(7);
  assert.ok(typeof cores[NEW].bedFill === 'function' && typeof cores[OLD].bedFill !== 'function', 'the new core has the bed fill, the old does not');
  assert.equal(cores[NEW].cargoOf(fresh(cores[NEW])), 0);
  w.unityInstance = { Module: { blwp: { core: cores[NEW], st: fresh(cores[NEW]) } } };
  const hexBytes = Uint8Array.from(Buffer.from(OLD, 'hex'));
  assert.equal(w.ARENA_USE_CORE(hexBytes).ok, true);
  assert.equal(w.unityInstance.Module.blwp.core, cores[OLD], 'Unity still runs the current core for a 2069b4c2 round');
  assert.equal(w.BLWP, cores[OLD], 'the jslib\'s ArenaInit would make the round\'s world on the current core');
  assert.equal(w.ARENA_USE_CORE(NEW).ok, true);
  assert.equal(w.unityInstance.Module.blwp.core, cores[NEW]);
  const no = w.ARENA_USE_CORE('ab'.repeat(32));
  assert.equal(no.ok, false);
  assert.match(no.why, /carries no such core/);
  assert.equal(w.unityInstance.Module.blwp.core, cores[NEW], 'a refused hash moved the core');
});

/** The page's own lines from naming the round to the refusal, run for one round. `not`: with the refusal's `return` taken out, to show that the test sees it. */
async function nameRound(w, round, { chosen = null, not = false } = {}) {
  const a = html.indexOf('      {\n        // (measured 2026-10-14 04:12-04:40Z: an RPS tap'), b = html.indexOf('      window.ARENA_GIVEN_ROUND = named.roundIdHex;', a);
  assert.ok(a > 0 && b > a, 'the join names the round, takes its core and goes on');
  let block = html.slice(a, b);
  assert.doesNotMatch(block, /\b(entryFor|openRound|Client\.at|lockStake|stakeFor)\b/, 'something of the round is made before its core is taken');
  if (not) { const was = block; block = block.replace(/(refuse\(core\.why\);\n[^\n]*\n\s*)return;/, '$1'); assert.notEqual(block, was); }
  Object.assign(w, { ARENA_GAME_CHOSEN: chosen, ARENA_JOIN: { state: 'joining' }, ARENA_JOIN_REFUSED: null });
  const join = new Function('window', 'ARENACLIENT', 'named', 'press', 'console', `return (async () => { const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; }; const thisJoin = window.ARENA_JOIN, givenUp = () => false, beside = null; ${block}\nreturn 'went on'; })();`);
  return { went: await join(w, { roundCoreHex: (r) => r.core }, { round, roundIdHex: '11'.repeat(32) }, {}, { log() {}, error() {} }), refused: w.ARENA_JOIN_REFUSED, join: w.ARENA_JOIN };
}

test('the join takes the round\'s core before anything of the round is made, and refuses a core it does not carry, by name', async () => {
  const w = await page(), UNKNOWN = 'ab'.repeat(32), old = { protocolVersion: 39 };
  const no = await nameRound(w, { ...old, core: UNKNOWN });
  assert.equal(no.went, undefined, 'the join went on with a core this page does not carry');
  assert.match(no.refused, /^that round runs core abababababababab\.\.\., and this page carries no such core/); assert.deepEqual({ ...no.join }, { state: 'refused', why: no.refused });
  assert.equal((await nameRound(w, { ...old, core: UNKNOWN }, { not: true })).went, 'went on', 'this test would not see a join that goes on');
  const yes = await nameRound(w, { ...old, core: OLD }); assert.equal(yes.went, 'went on'); assert.equal(yes.refused, null); assert.equal(w.BLWP, w.ARENA_CORES[OLD]);
});

// A HOSTED ROUND (protocol 40 and later) runs no core in this page. A core its game's manifest does not list is refused where the stake is dealt: stakeFor asks gameIsKnownGood first
// (core-gate.test.js), and no lock is made before it
test('a hosted round takes no core here; its stake is dealt by stakeFor, which refuses an unlisted core, before any lock is made', async () => {
  const w = await page(), r = await nameRound(w, { protocolVersion: 42, core: 'ab'.repeat(32) }); assert.equal(r.went, 'went on'); assert.equal(r.refused, null);
  const join = html.slice(html.indexOf('async function joinNamedRound(')), dealt = join.search(/dealtAhead \|\| await ARENACLIENT\.stakeFor\(/), lock = join.search(/ARENACLIENT\.lockStake\(/);
  assert.ok(dealt > 0 && lock > dealt, 'the stake is locked before it is dealt'); assert.equal(html.split('ARENACLIENT.lockStake(').length, 2, 'another place locks a stake');
  assert.equal((html.match(/ARENACLIENT\.stakeFor\(/g) || []).length, 2, 'the join and the stake dealt ahead');
  const lib = readFileSync(new URL('../src/join.js', import.meta.url), 'utf8'), at = lib.indexOf('export async function stakeFor(');
  assert.ok(at > 0 && lib.slice(at, lib.indexOf('dealHandout(', at)).includes('if (!core.ok) throw new Error(core.why);'), 'stakeFor deals without asking for the core');
});
