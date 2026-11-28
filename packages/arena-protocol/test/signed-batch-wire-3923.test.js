// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3923 (found by the #3918 mixed devnet): a 2.0 client's signed batches began with 0x4e, which a 1.9 seat does not know ("no frame of this
// protocol begins with 0x4e"), so its run had no inputs and closed FORFEIT 0; a 1.9 page's 0x36 batches read as TYPE_AUDIT on a 2.0 seat.
// The /play wire byte of a signed batch is 1.9's 0x36 on both lines, and a 2.0 seat reads 0x36 and 0x4e as the same signed batch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeInputBatch, batchId, joinSignedBatch, splitSignedBatch, signedBatchFrame, isSignedBatchFrame } from '../src/batch.js';
import { TYPE_SIGNED_INPUT_BATCH, SIGNED_INPUT_BATCH_WIRE_BYTE, TYPE_AUDIT } from '../src/constants.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const batch = { roundId: b32(7), entryId: b32(9), previousHash: new Uint8Array(32), firstTick: 120,
  ticks: [[65536, 0, 0, 0, 0], [0, 0, 65536, 0, 1]], liquidations: [], loads: [[120, 17314, 42]] };
const sig = new Uint8Array(64).fill(5);

test('a signed batch goes on the wire with 1.9\'s byte 0x36, the bytes a 1.9 seat takes', () => {
  assert.equal(SIGNED_INPUT_BATCH_WIRE_BYTE, 0x36, '1.9 constants.js TYPE_SIGNED_INPUT_BATCH = 0x36');
  const body = encodeInputBatch(batch);
  const frame = joinSignedBatch(body, sig);
  assert.equal(frame[0], 0x36);
  // 1.9's frame, byte for byte: 0x36 || the batch || the 64 signature bytes
  assert.deepEqual(frame, Uint8Array.from([0x36, ...body, ...sig]));
});

test('a 2.0 seat reads 0x36 and 0x4e as the same signed batch, and only on /play\'s reading', () => {
  const wire = joinSignedBatch(encodeInputBatch(batch), sig);
  const inner = signedBatchFrame(wire);
  assert.equal(inner[0], TYPE_SIGNED_INPUT_BATCH);
  assert.equal(wire[0], 0x36, 'the frame it was handed is not changed');
  assert.ok(isSignedBatchFrame(wire) && isSignedBatchFrame(inner));
  for (const f of [wire, inner]) {
    const s = splitSignedBatch(f);
    assert.deepEqual(s.id, batchId(batch));
    assert.deepEqual(s.signature, sig);
  }
  const other = Uint8Array.from([TYPE_AUDIT === 0x36 ? 0x37 : 0x38, 1, 2]);
  assert.equal(signedBatchFrame(other), other, 'every other frame as it came');
});
