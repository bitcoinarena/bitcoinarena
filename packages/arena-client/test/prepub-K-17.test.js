// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4873 (prepub K-17): ONE BYZANTINE GUARDIAN MADE EVERY FUNDED LOCK REFUSED. The lock client reads the contract at a lock's outpoint
// from a threshold of guardians agreeing on its id and kept the SMALLEST blocks-left count among them; stored_expiration = block count + that.
// One guardian answering the right id with 0 blocks left turned every funded lock into "the guardians hold expiration N, and the lock client
// built M" - the stake spent, the entry refused. The id the threshold holds is the hash of the contract built with computed_expiration, so the
// expiration is the one the contract commits to; the count is no reason to refuse. (The wasm now also keeps the (f+1)-th smallest count, and
// reads recovery pages from f+1 guardians - Rust, not testable here; the committed wasm needs the owner's rebuild.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockFromClient } from '../src/lock-result.js';

const b = (n, len) => new Uint8Array(len).fill(n);
const KEYS = { point: b(2, 33), claimPk: b(3, 33), refundPk: b(2, 33) };
const answer = (over = {}) => ({
  txid: 'ab'.repeat(32), out_idx: 0, block_count_at_lock: 306, expiry_delta: 150,
  computed_contract_id: 'cd'.repeat(32), computed_expiration: 456, stored_contract_id: 'cd'.repeat(32),
  stored_blocks_left: 150, block_count_at_read: 306, stored_expiration: 456, ids_match: true, amount_msat: 980000, ...over,
});

test('prepub K-17: a funded lock whose held id is the one built is taken at the expiration it commits to, whatever one guardian counts', () => {
  // the byzantine guardian answered 0 blocks left: the client's stored_expiration is the block count at the read
  const got = lockFromClient(JSON.stringify(answer({ stored_blocks_left: 0, stored_expiration: 306 })), KEYS);
  assert.equal(got.fields.expiration, 456);
  assert.equal(got.contractId, 'cd'.repeat(32));
  // a count one block off (a block between the two reads) is no refusal either
  assert.equal(lockFromClient(answer({ stored_expiration: 457 }), KEYS).fields.expiration, 456);
});

test('prepub K-17: another contract held at the outpoint is still refused', () => {
  assert.throws(() => lockFromClient(answer({ ids_match: false, stored_contract_id: 'ee'.repeat(32), stored_expiration: 306 }), KEYS), /another contract at that outpoint/);
  assert.throws(() => lockFromClient(answer({ stored_contract_id: 'ee'.repeat(32) }), KEYS), /another contract at that outpoint/);
  assert.throws(() => lockFromClient(answer({ computed_expiration: 0 }), KEYS), /built no expiration/);
});
