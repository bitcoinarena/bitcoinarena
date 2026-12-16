// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Parity, memory-safety, and browser-fallback tests for the Node native SHA-256 fast path (kanban #4905).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha256bytes, sha256bytesPure, sha256hex, sha256pair } from '../src/sha256.js';
import { sha256, taggedHash, toHex } from '../src/hash.js';
import { utf8Encode } from '../src/utf8.js';

const LENGTHS = [0, 1, 2, 31, 32, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 512, 1000, 4096, 65536];

test('native sha256bytes and sha256hex match pure-JS and node:crypto across block boundaries', () => {
  for (const len of LENGTHS) {
    const input = Uint8Array.from({ length: len }, (_, i) => ((i * 131 + len) & 255));
    const expected = createHash('sha256').update(input).digest();
    const gotNative = sha256bytes(input);
    const gotPure = sha256bytesPure(input);
    const gotWrapper = sha256(input);

    assert.equal(gotNative.constructor, Uint8Array, `len=${len}: constructor`);
    assert.equal(gotNative.byteLength, 32, `len=${len}: byteLength`);
    assert.equal(gotNative.buffer.byteLength, 32, `len=${len}: must not pin 8 KB Buffer slab`);
    assert.deepEqual(gotNative, new Uint8Array(expected), `len=${len}: native vs node:crypto`);
    assert.deepEqual(gotPure, gotNative, `len=${len}: pure vs native`);
    assert.deepEqual(gotWrapper, gotNative, `len=${len}: hash.sha256 vs native`);
    assert.equal(sha256hex(input), expected.toString('hex'), `len=${len}: hex`);
  }
});

test('sha256bytes handles subarray views with non-zero byteOffset and plain byte arrays', () => {
  const backing = Uint8Array.from({ length: 200 }, (_, i) => (i * 17) & 255);
  const slice = backing.subarray(37, 151);
  assert.deepEqual(sha256bytes(slice), sha256bytesPure(slice));
  assert.equal(sha256hex(slice), toHex(sha256bytesPure(slice)));

  const plain = [1, 2, 3, 4, 5, 250, 251, 252];
  assert.deepEqual(sha256bytes(plain), sha256bytesPure(plain));
  assert.equal(sha256hex(plain), toHex(sha256bytesPure(plain)));
});

test('sha256pair and taggedHash match pure-JS concatenation across tags and sizes', () => {
  const tags = ['BIP0340/challenge', 'ARENA/v1/round', 'ARENA/v1/entry', ''];
  for (const tag of tags) {
    const d = sha256bytesPure(utf8Encode(tag));
    const prefix = new Uint8Array(64);
    prefix.set(d, 0);
    prefix.set(d, 32);

    for (const len of [0, 1, 32, 55, 56, 64, 1000]) {
      const msg = Uint8Array.from({ length: len }, (_, i) => ((i * 73 + tag.length) & 255));
      const joined = new Uint8Array(64 + len);
      joined.set(prefix, 0);
      joined.set(msg, 64);
      const want = sha256bytesPure(joined);

      const gotPair = sha256pair(prefix, msg);
      const gotTagged = taggedHash(tag, msg);
      assert.equal(gotPair.buffer.byteLength, 32, 'sha256pair must not pin 8 KB slab');
      assert.deepEqual(gotPair, want, `sha256pair tag=${tag} len=${len}`);
      assert.deepEqual(gotTagged, want, `taggedHash tag=${tag} len=${len}`);
    }
  }
});

test('inputs that are not a Uint8Array of this realm get exactly the pure-JS answer or the pure-JS error, as in a browser', async () => {
  const { runInNewContext } = await import('node:vm');
  const outcome = (f, x) => { try { return toHex(f(x)); } catch (e) { return `throws ${e?.constructor?.name}`; } };
  const hexOutcome = (x) => { try { return sha256hex(x); } catch (e) { return `throws ${e?.constructor?.name}`; } };
  const odd = [null, undefined, 'abc', 'x'.repeat(100), 42, new ArrayBuffer(80), [1, 2, 3], Array.from({ length: 70 }, (_, i) => i),
    new Uint16Array(40), runInNewContext('new Uint8Array(96).fill(7)'), runInNewContext('new Uint8Array(3).fill(7)')];
  for (const x of odd) {
    assert.equal(outcome(sha256bytes, x), outcome(sha256bytesPure, x), `sha256bytes(${Object.prototype.toString.call(x)})`);
    const pureHex = outcome(sha256bytesPure, x);
    assert.equal(hexOutcome(x), pureHex, `sha256hex(${Object.prototype.toString.call(x)})`);
  }
});

test('a detached, shrunk-out-of-bounds or proxied part gets the pure-JS answer or error, in either position and in taggedHash', () => {
  const outcome = (f) => { try { return toHex(f()); } catch (e) { return `throws ${e?.constructor?.name}`; } };
  const pureTagged = (tag, msg) => { const t = sha256bytesPure(utf8Encode(tag)); const b = new Uint8Array(64 + msg.length); b.set(t, 0); b.set(t, 32); b.set(msg, 64); return sha256bytesPure(b); };
  const pairPure = (a, b) => { const buf = new Uint8Array(a.length + b.length); buf.set(a, 0); buf.set(b, a.length); return sha256bytesPure(buf); };
  const detached = () => { const x = new Uint8Array(8); x.buffer.transfer(); return x; };
  const shrunk = () => { const ab = new ArrayBuffer(100, { maxByteLength: 200 }); const x = new Uint8Array(ab, 10, 75); ab.resize(8); return x; };
  const proxied = () => new Proxy(new Uint8Array(64).fill(3), { get: (t, k) => t[k] });
  const big = new Uint8Array(64).fill(9);
  for (const make of [detached, shrunk, proxied]) {
    assert.equal(outcome(() => sha256pair(big, make())), outcome(() => pairPure(big, make())), `pair(big, ${make.name})`);
    assert.equal(outcome(() => sha256pair(make(), big)), outcome(() => pairPure(make(), big)), `pair(${make.name}, big)`);
    assert.equal(outcome(() => sha256bytes(make())), outcome(() => sha256bytesPure(make())), `bytes(${make.name})`);
    assert.equal(outcome(() => taggedHash('t', make())), outcome(() => pureTagged('t', make())), `taggedHash(${make.name})`);
  }
  assert.equal(toHex(sha256pair(big, new Uint8Array(0))), toHex(pairPure(big, new Uint8Array(0))), 'a real empty part still hashes');
});

test('a relabelled, subclassed or length-overridden array gets the pure-JS answer or error; a Buffer hashes the same', () => {
  const outcome = (f) => { try { return toHex(f()); } catch (e) { return `throws ${e?.constructor?.name}`; } };
  const pairPure = (a, b) => { const buf = new Uint8Array(a.length + b.length); buf.set(a, 0); buf.set(b, a.length); return sha256bytesPure(buf); };
  const relabelled = () => Object.setPrototypeOf(new Uint16Array(64).fill(257), Uint8Array.prototype);
  const longer = () => Object.defineProperty(new Uint8Array(64).fill(5), 'length', { value: 65 });
  const shorter = () => Object.defineProperty(new Uint8Array(80).fill(5), 'length', { value: 64 });
  const shifting = () => { let n = 0; return Object.defineProperty(new Uint8Array(96).fill(6), 'length', { get: () => (n++ % 2 ? 64 : 96) }); };
  class Sub extends Uint8Array { get length() { return 64; } }
  const subclassed = () => new Sub(72).fill(8);
  const buffer = () => Buffer.alloc(100, 4);
  const big = new Uint8Array(64).fill(9);
  for (const make of [relabelled, longer, shorter, shifting, subclassed, buffer]) {
    assert.equal(outcome(() => sha256bytes(make())), outcome(() => sha256bytesPure(make())), `bytes(${make.name})`);
    assert.equal(outcome(() => sha256hex(make())), outcome(() => toHex(sha256bytesPure(make()))), `hex(${make.name})`);
    assert.equal(outcome(() => sha256pair(big, make())), outcome(() => pairPure(big, make())), `pair(big, ${make.name})`);
    assert.equal(outcome(() => sha256pair(make(), big)), outcome(() => pairPure(make(), big)), `pair(${make.name}, big)`);
  }
});
