// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regression test for kanban #5011: fromHex and protocol hex decoders must reject non-hex input.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fromHex, toHex } from '../src/hash.js';
import { headerTimeMs } from '../src/publication.js';
import { servedNodesRoot } from '../src/served-nodes.js';
import { bookBatchId } from '../src/order-book.js';
import { matchRecordId } from '../src/match.js';

test('#5011 fromHex rejects non-hex input instead of silently decoding via parseInt', () => {
  assert.throws(() => fromHex('zz1g'), /hex/i, "'zz1g' must throw, not decode to [0, 1]");
  for (const bad of ['0g', 'g0', 'zz', '00 11', '0x12', '+1', '-1', '1\n', 'a\t', 'éa', '00GG']) {
    assert.throws(() => fromHex(bad), /hex/i, `must reject ${JSON.stringify(bad)}`);
  }
  for (const odd of ['a', 'abc', '0']) {
    assert.throws(() => fromHex(odd), /odd-length hex/i, `must reject odd-length ${JSON.stringify(odd)}`);
  }
  for (const nonStr of [null, undefined, 123, {}, new Uint8Array(2)]) {
    assert.throws(() => fromHex(nonStr), /hex/i, `must reject non-string ${String(nonStr)}`);
  }
});

test('#5011 fromHex preserves exact decoding for empty, lowercase, uppercase, and mixed-case hex', () => {
  assert.deepEqual(fromHex(''), new Uint8Array(0));
  assert.deepEqual(
    fromHex('000102030405060708090a0b0c0d0e0f10feff'),
    new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 254, 255]),
  );
  assert.deepEqual(fromHex('DEADBEEF'), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
  assert.equal(toHex(fromHex('0123456789AbCdEf')), '0123456789abcdef');
});

test('#5011 protocol modules that had hand-written hex decoders reject non-hex strings', () => {
  const bad32 = 'zz'.repeat(32);
  const bad80 = 'zz'.repeat(80);
  const z32 = new Uint8Array(32);

  assert.throws(() => headerTimeMs(bad80), /hex/i, 'publication.headerTimeMs must reject non-hex');
  assert.throws(() => servedNodesRoot({ fromMs: 0n, toMs: 1n, nodes: [{ key: bad32, rounds: 1 }] }), /hex/i, 'served-nodes.servedNodesRoot must reject non-hex');
  assert.throws(() => bookBatchId({ roundId: z32, k: 0n, orderIds: [bad32] }), /hex/i, 'order-book.bookBatchId must reject non-hex');
  assert.throws(() => matchRecordId({ gameId: z32, roundId: z32, identities: [bad32, bad32], score: [1, 0] }), /hex/i, 'match.matchRecordId must reject non-hex');
});
