// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6996: a merkle branch has at most as many steps as a block can have levels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merkleRootFromProof, provesTransaction, MERKLE_STEPS_MOST } from '../src/chain.js';

const txid = new Uint8Array(32).fill(1), step = new Uint8Array(32).fill(2), branch = (n) => Array.from({ length: n }, () => step);
test('up to the most steps a branch folds as before; a longer one proves nothing', () => {
  for (const n of [0, 1, 17, MERKLE_STEPS_MOST]) { const root = merkleRootFromProof(txid, branch(n), 0), header = new Uint8Array(80); header.set(root, 36); assert.equal(provesTransaction(header, txid, branch(n), 0), true); }
  assert.throws(() => merkleRootFromProof(txid, branch(MERKLE_STEPS_MOST + 1), 0), /at most 32 steps/);
  assert.equal(provesTransaction(new Uint8Array(80), txid, branch(100000), 0), false); assert.equal(provesTransaction(new Uint8Array(80), txid, undefined, 0), false);
});
