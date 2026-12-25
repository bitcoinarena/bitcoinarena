// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression test for kanban #5003: unified strict byte utilities in bytes.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { toHex } from '../src/bytes.js';
import { toHex as hashToHex, fromHex as hashFromHex } from '../src/hash.js';
import { compareBytes as payoutCompareBytes } from '../src/payout.js';
import { contractIsForThisBuild } from '../src/contracts.js';
import { authorityAt } from '../src/authority.js';

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

test('#5003 bytes.js exports unified strict byte utilities re-exported by hash.js and payout.js', async () => {
  const B = await import('../src/bytes.js');
  assert.equal(B.toHex, hashToHex, 'hash.js re-exports bytes.js toHex');
  assert.equal(B.fromHex, hashFromHex, 'hash.js re-exports bytes.js fromHex');
  assert.equal(B.compareBytes, payoutCompareBytes, 'payout.js re-exports bytes.js compareBytes');

  // isBytes / isBytes32
  const z32 = new Uint8Array(32);
  assert.equal(B.isBytes32(z32), true);
  assert.equal(B.isBytes32(new Uint8Array(31)), false);
  assert.equal(B.isBytes32(new Uint8Array(33)), false);
  assert.equal(B.isBytes32(new Array(32).fill(0)), false);
  assert.equal(B.isBytes32(null), false);
  assert.equal(B.isBytes(new Uint8Array(4), 4), true);
  assert.equal(B.isBytes(new Uint8Array(4), 5), false);
  assert.equal(B.isBytes([1, 2, 3, 4], 4), false);

  // bytesEqual: strict Uint8Array + exact length
  assert.equal(B.bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
  assert.equal(B.bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3])), false, 'prefix must not equal longer array');
  assert.equal(B.bytesEqual(new Uint8Array(0), new Uint8Array([1])), false, 'empty must not equal non-empty');
  assert.equal(B.bytesEqual([1, 2], new Uint8Array([1, 2])), false, 'plain Array must not equal Uint8Array');
  assert.equal(B.bytesEqual(null, new Uint8Array(0)), false);

  // compareBytes: strict Uint8Array + length tie-break
  assert.equal(B.compareBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2])), 0);
  assert.ok(B.compareBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3])) < 0);
  assert.ok(B.compareBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0])) < 0);
  assert.throws(() => B.compareBytes([1, 2], new Uint8Array([1, 2])), TypeError);

  // joinBytes: strict Uint8Array concatenation
  assert.deepEqual(B.joinBytes(), new Uint8Array(0));
  assert.deepEqual(B.joinBytes(new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])), new Uint8Array([1, 2, 3, 4, 5]));
  assert.throws(() => B.joinBytes(new Uint8Array([1]), [2]), TypeError);
});

test('#5003 authority.js rejects a 33-byte networkId whose first 32 bytes match rotation.networkId', () => {
  const net32 = new Uint8Array(32).fill(0x11);
  const net33 = new Uint8Array(33);
  net33.set(net32, 0);
  net33[32] = 0x99;
  const auth = new Uint8Array(32).fill(0x22);
  const rec = new Uint8Array(32).fill(0x33);
  const newAuth = new Uint8Array(32).fill(0x44);
  const rot = { networkId: net32, serial: 1n, validFrom: 0, newAuthority: newAuth, signature: new Uint8Array(64).fill(0x55) };
  const r = authorityAt({ networkId: net33, authority: auth, recovery: rec, rotations: [rot], height: 10, verify: () => true });
  assert.deepEqual(r.authority, auth, '33-byte networkId must not match 32-byte rotation.networkId via length-unchecked .every()');
});

// toHex's engine paths (Buffer's hexSlice, Uint8Array's toHex) against the pairs it replaced, value for value and error for error.
const PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
function byPairs(bytes) {
  const out = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = PAIRS[bytes[i]];
  return out.join('');
}
// a long answer by its hash, so a red prints a line and not a megabyte
const told = (s) => (s.length > 200 ? `${s.length} characters, ${createHash('sha256').update(s).digest('hex')}` : s);
const answerOf = (f, x) => { try { return { value: told(f(x)) }; } catch (e) { return { error: `${e.constructor.name}: ${e.message}` }; } };

class Plain extends Uint8Array {}
class Short extends Uint8Array { get length() { return 1; } }
class Long extends Uint8Array { get length() { return 5; } }
const u8 = (...v) => new Uint8Array(v);
const withLength = (a, value) => Object.defineProperty(a, 'length', { value });
// each case is made afresh for each side
const ODD = {
  null: () => null, undefined: () => undefined, number: () => 5, object: () => ({}), digits: () => '123', array: () => [0, 255, 256, -1, 1.5],
  frozen: () => Object.freeze([1, 2]), badLength: () => ({ length: -1 }), textLength: () => ({ length: '0' }), int8: () => new Int8Array([-1, 5]),
  uint16: () => new Uint16Array([1, 300]), clamped: () => new Uint8ClampedArray([1, 2]), dataView: () => new DataView(new ArrayBuffer(2)),
  arrayBuffer: () => new ArrayBuffer(2), empty: () => u8(), subarray: () => u8(9, 8, 7, 6).subarray(1, 3), buffer: () => Buffer.from([1, 2, 3]),
  subclass: () => new Plain([4, 5]), shorterSubclass: () => new Short([4, 5, 6]), longerSubclass: () => new Long([4, 5]),
  ownShorter: () => withLength(u8(1, 2, 3), 2), ownLonger: () => withLength(u8(1, 2), 4), ownText: () => withLength(u8(1, 2), 'x'),
  proxy: () => new Proxy(u8(1), {}), answeringProxy: () => new Proxy(u8(1), { get: (t, k) => (k === 'length' ? 2 : 7) }),
  madeUp: () => Object.create(Uint8Array.prototype), otherPrototype: () => Object.setPrototypeOf(new Uint16Array([258]), Uint8Array.prototype),
  otherRealm: () => vm.runInNewContext('new Uint8Array([3, 250])'),
  detached: () => { const a = u8(1, 2); a.buffer.transfer(); return a; },
  outOfBounds: () => { const ab = new ArrayBuffer(4, { maxByteLength: 8 }); const a = new Uint8Array(ab, 2, 2); ab.resize(1); return a; },
  shared: () => { const a = new Uint8Array(new SharedArrayBuffer(3)); a.set([1, 171, 255]); return a; },
  large: () => new Uint8Array(600_000).fill(5),
};

/** bytes.js loaded into a realm of its own, as a page or a core's sandbox loads it; `before` sets up what that realm has. */
function loadedWith(before) {
  const realm = vm.createContext({});
  before(realm);
  const source = readFileSync(join(SRC_DIR, 'bytes.js'), 'utf8').replace(/^export /gm, '');
  return vm.runInContext(`${source}\ntoHex;`, realm);
}
// what a browser's Uint8Array.prototype.toHex does, a detached array refused as the standard has it
function browserToHex() {
  if (this.buffer.detached) throw new TypeError('toHex on a detached array');
  return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex');
}

test('#5003 toHex answers as the two-characters-a-byte join did, whichever engine it took, over random and odd input', () => {
  const calls = { hexSlice: 0, toHex: 0 };
  const hexSlice = Buffer.prototype.hexSlice;
  const sides = {
    node: toHex,
    hexSliceRealm: loadedWith((r) => { r.Buffer = { prototype: { hexSlice(...a) { calls.hexSlice++; return hexSlice.apply(this, a); } } }; }),
    toHexRealm: loadedWith((r) => { vm.runInContext('Uint8Array', r).prototype.toHex = function () { calls.toHex++; return browserToHex.call(this); }; }),
    neither: loadedWith((r) => { vm.runInContext('delete Uint8Array.prototype.toHex', r); }),
  };
  // a fixed generator, so a red names the same input again
  let seed = 1;
  const next = () => (seed = (Math.imul(seed, 48271) >>> 0) % 2147483647);
  for (let k = 0; k < 300; k++) {
    const whole = new Uint8Array(next() % 90 + (k % 50 === 0 ? 1000 : 0));
    for (let i = 0; i < whole.length; i++) whole[i] = next() >>> 8;
    const from = next() % (whole.length + 1);
    const bytes = k % 2 ? whole.subarray(from) : whole;
    for (const [side, f] of Object.entries(sides)) assert.equal(f(bytes), byPairs(bytes), `${side}, input ${k}`);
  }
  for (const [name, make] of Object.entries(ODD)) {
    for (const [side, f] of Object.entries(sides)) assert.deepEqual(answerOf(f, make()), answerOf(byPairs, make()), `${side}, ${name}`);
  }
  assert.ok(calls.hexSlice > 250 && calls.toHex > 250, `the engines ran: ${JSON.stringify(calls)}`);
});

test('#5003 toHex takes its engine once, as it loads, and hands it only a real Uint8Array at its true length', () => {
  const seen = [];
  let realm;
  const f = loadedWith((r) => { realm = r; r.Buffer = { prototype: { hexSlice(start, end) { seen.push([start, end]); return 'engine'; } } }; });
  assert.equal(f(u8(1, 2, 3)), 'engine');
  realm.Buffer.prototype.hexSlice = () => 'changed later';
  assert.equal(f(u8(1)), 'engine', 'the engine taken at load stays');
  assert.equal(f([1, 2]), '0102');
  assert.equal(f(new Short([4, 5])), '04');
  assert.equal(f(u8()), '');
  assert.deepEqual(seen, [[0, 3], [0, 1]]);
});

test('#5003 arena-protocol/src has no hand-written toHex loops or length-unchecked byte-equality copies', () => {
  const badToHex = [];
  const badEq = [];
  for (const f of readdirSync(SRC_DIR).filter((x) => x.endsWith('.js')).sort()) {
    // hosting-origin.js imports nothing by design (the page bundle holds it beside any other module), so it keeps its own hex helper
    if (f === 'bytes.js' || f === 'census.js' || f === 'hosting-origin.js') continue;
    const lines = readFileSync(join(SRC_DIR, f), 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const code = line.replace(/\/\/.*$/, '');
      if (/toString\(16\)\.padStart\(2,\s*'0'\)/.test(code) && !/0x\$\{/.test(code)) {
        badToHex.push(`${f}:${idx + 1}`);
      }
      if (/\.every\(\([a-z]+,\s*i\)\s*=>\s*[a-z]+\s*===\s*[a-zA-Z0-9_.]+\[i\]\)/.test(code) && !/\.length\s*===/.test(code)) {
        badEq.push(`${f}:${idx + 1}`);
      }
    });
  }
  assert.deepEqual(badToHex, [], `hand-written bytes-to-hex left in: ${badToHex.join(', ')}`);
  assert.deepEqual(badEq, [], `length-unchecked .every() byte equality left in: ${badEq.join(', ')}`);
});
