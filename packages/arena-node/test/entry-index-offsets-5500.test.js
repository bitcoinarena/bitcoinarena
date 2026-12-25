// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ENTRY INDEXES READ FIXED BYTES OF THE STORED CONTRACT (kanban #5500): entries_by_round_player at 36..67 (the player key, round.js
// entriesOfKey) and entries_by_round_shares at 192..223 (the vss_shares_ref, round.js looseHandouts). An encoder that moves either field
// makes both doors answer wrongly with no error, so the store's own index expressions are read against an encoded contract here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { openStore } from '../src/store.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const ENTRY = {
  roundId: b32(1), playerPubkey: b32(2), sessionPubkey: b32(3), stakeCommitment: b32(4), stakeMsat: 2000000n, feeMsat: 100000n, donationMsat: 100000n,
  joinTick: 7, worldSecret: b32(5), vssSharesRef: b32(6), stakePoint: new Uint8Array(33).fill(7), feePreimage: b32(8),
  stakeLockOutpoint: { txid: b32(9), outIdx: 0n }, feeLockOutpoint: { txid: b32(9), outIdx: 1n }, claimKeyAttestationRef: b32(10),
};

const indexed = (db, name) => {
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?").get(name);
  return sql.match(/substr\(contract, \d+, 32\)/)[0];
};

test('the entry indexes read the player key and the vss_shares_ref of a stored contract, for every entry shape', () => {
  const db = openStore(':memory:');
  const player = indexed(db, 'entries_by_round_player'), shares = indexed(db, 'entries_by_round_shares');
  for (const e of [ENTRY, { ...ENTRY, pick: 3 }, { ...ENTRY, donationOutpoints: [{ txid: b32(11), outIdx: 2n }] }]) {
    const contract = encodeEntryContract(e);
    const got = db.prepare(`SELECT ${player} AS player, ${shares} AS shares FROM (SELECT ? AS contract)`).get(contract);
    assert.equal(toHex(got.player), toHex(e.playerPubkey));
    assert.equal(toHex(got.shares), toHex(e.vssSharesRef));
  }
});
