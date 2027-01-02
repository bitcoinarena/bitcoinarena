// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// critic c8337: the seed writers the change left with a real random source, run from the page's own text in a staged tab without a seed
import test from 'node:test'; import assert from 'node:assert/strict'; import vm from 'node:vm'; import { readFileSync } from 'node:fs';
import { tabSeed } from '../src/join.js'; import { presenceProofFor, identityProofFor } from '../src/identity.js'; import { feldmanGroup } from '../../arena-node/src/curve.js';
const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = page.indexOf(from); assert.ok(a >= 0, 'found: ' + from); assert.equal(page.indexOf(from, a + 1), -1, 'once: ' + from); const b = page.indexOf(to, a); assert.ok(b > a); return page.slice(a, b + to.length); };
const store = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const tab = (staged = true) => {
  const s = store(), asks = [], id = 'ab'.repeat(32);
  const window = { sessionStorage: s, ARENA_CURVE: Object.assign(Object.create(feldmanGroup), feldmanGroup, { signSchnorr: () => new Uint8Array(64) }), ARENA_NO_SEED_AT_START: true, ARENA_WALLET_SCREEN: { shown: false }, ...(staged ? { ARENA_TO_LOGIN: (w) => asks.push(w) } : {}) };
  const ctx = vm.createContext({ window, sessionStorage: s, crypto, Uint8Array, console, id, roundIdHex: id, h: { entryIdHex: 'cd'.repeat(32) }, hereProofs: new Map(), ARENACLIENT: { tabSeed, presenceProofFor, identityProofFor } });
  vm.runInContext(cut('window.ARENA_START_PENDING = () =>', ';'), ctx);
  return { s, asks, ctx, run: (c) => { try { return vm.runInContext(c, ctx); } catch (e) { return e; } } };
};
const REAL = "random: (n) => { if (window.ARENA_TO_LOGIN) throw new Error('this tab has no wallet yet'); return crypto.getRandomValues(new Uint8Array(n)); }";   // the line as the cure left it: the real random source, refusing in the frame
const seedOf = (t) => t.s.getItem('arena.player.seed');
const J = cut('const noPress = !!(thisJoin && thisJoin.onlyKept)', 'const roundWithId').split('\n').find((l) => l.includes('const seed = ARENACLIENT.tabSeed('));
const L = (from, to) => cut(from, to);
const cases = {
  'join (joinNamedRound)': () => '{ ' + J + ' }',
  'hosted look tap (ARENA_HOSTED_LOOK)': () => 'let tap; ' + L('try { tap = ARENACLIENT.presenceProofFor({ roundIdHex, storage', '}'.concat(' catch')).replace(/ catch$/, ' catch (e) { tap = null; }'),
  'in-page tap (hide)': () => 'let tap; ' + L('try { tap = ARENACLIENT.presenceProofFor({ roundIdHex: id, storage', '} catch').replace(/ catch$/, ' catch (e) { tap = null; }'),
  'reveal identity': () => 'let identity; ' + L('try { identity = ARENACLIENT.identityProofFor({ roundIdHex: id', '} catch').replace(/ catch$/, ' catch (e) { identity = null; }'),
  'here proof': () => 'let proof; ' + L('try { proof = hereProofs.get(id) || ARENACLIENT.presenceProofFor(', '} catch').replace(/ catch$/, ' catch (e) { proof = null; }'),
};
for (const [name, code] of Object.entries(cases)) {
  test('staged, no seed: ' + name + ' makes no seed', () => { const t = tab(); assert.equal(vm.runInContext('window.ARENA_START_PENDING()', t.ctx), true); const c = code(); assert.ok(c.includes(REAL), c); t.run(c); assert.equal(seedOf(t), null, 'a seed was made'); });
  test('control, not staged: ' + name + ' runs and makes one', () => { const t = tab(false); t.run(code()); assert.match(String(seedOf(t)), /^[0-9a-f]{64}$/); });
}
for (const name of ['collectSeed', 'walletSeed']) test('staged, no seed: ' + name + ' makes no seed (guarded by START_PENDING)', () => {
  const t = tab(), c = name === 'collectSeed' ? L('function collectSeed() {', '\n    }') : L('const walletSeed = () => {', '\n    };');
  assert.equal(t.run('{ ' + c + ' ' + name + '() }'), null); assert.equal(seedOf(t), null); });
