// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression test for kanban #5003: unified strict byte utilities in bytes.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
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
