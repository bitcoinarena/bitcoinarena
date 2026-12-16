// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5125: the paid day round's invalid states (docs/STATE-MACHINES.md section 16) - retries, many tabs, a reorg near the expiry - each
// with the state it must not reach. The seat's restart and abstain states are arena-node day-pot-seat-5125's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayPotTable, dayDoorFits } from '../src/day-pot.js';
import { dayAckRows } from '../src/day-pot-check.js';
import { arenaLockMatchesEntry } from '../src/arena-lock.js';
import { lockMatchesEntry, refundKeyOf } from '../src/stake-lock.js';
import { DELIVERED, FAILED } from '../src/payout.js';
import { toHex } from '../src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const STAKE = 100000n, FEE = 10000n;
const paidEntry = (i, a = 0, score = 1000 - i, over = {}) => ({ entryId: toHex(Uint8Array.from([0xa0 + a, i, ...new Uint8Array(30)])), pubkey: b32(0x10 + i), attempt: a,
  stakeMsat: a ? 0n : STAKE, feeMsat: a ? 0n : FEE, donationMsat: 0n, outcome: a ? DELIVERED : FAILED, score, ...over });

test('#5125 states: retries - the same table, the same ack rows, however often and in whatever order a seat reads the day', () => {
  const entries = [];
  for (let i = 0; i < 9; i++) { entries.push(paidEntry(i)); entries.push(paidEntry(i, 1, 2000 - i * 3)); }
  const one = dayPotTable({ entries }), rows = dayAckRows(one, entries);
  for (let k = 0; k < 5; k++) {
    const shuffled = [...entries].sort(() => (k % 2 ? 1 : -1) * (Math.random() - 0.5));
    const t = dayPotTable({ entries: shuffled });
    assert.deepEqual(t.rows.map((r) => [r.entryId, r.payoutMsat]), one.rows.map((r) => [r.entryId, r.payoutMsat]));
    assert.deepEqual(dayAckRows(t, shuffled).map((r) => [toHex(Uint8Array.from(Buffer.from(String(r.entryId), 'hex'))), r.amountMsat]).length, rows.length);
    assert.deepEqual(dayAckRows(t, shuffled).map((r) => r.amountMsat), rows.map((r) => r.amountMsat));
  }
});

test('#5125 states: many tabs - two paid entries of one key are one player; the second is refunded whole, never a second share', () => {
  const twice = { ...paidEntry(0), entryId: toHex(Uint8Array.from([0xa9, 0, ...new Uint8Array(30)])), score: 5000 };
  const t = dayPotTable({ entries: [paidEntry(0), twice, paidEntry(1), paidEntry(2)] });
  assert.equal(t.players, 3, 'one key, one player');
  const extra = t.rows.find((r) => r.entryId === twice.entryId);
  assert.equal(extra.payoutMsat, extra.netMsat, 'its stake comes back whole');
  assert.equal(extra.won, false);
  // its better score on the second paid entry still counts as that player's run (one key's best), never as another player's
  assert.equal(t.ranking[0].best, 5000);
  assert.equal(dayDoorFits({ day: { paid: true }, entry: { attempt: 0, stakeMsat: STAKE, playerPubkey: b32(0x10) }, paidKeys: [b32(0x10)] }).ok, true,
    'the door does not take the same key for a second player (dayEntryFits refuses its second attempt 0 itself)');
});

test('#5125 states: a reorg near the expiry - a lock naming a block count above the federation\'s height is refused; the expiry-near void stays', () => {
  const H = 5000, stall = 100, seatKeys = [b32(0x61), b32(0x62)];   // a small stall_blocks: an Arena lock's fallback comes before its expiration (arenaLockValid)
  const entry = { roundId: b32(9), playerPubkey: b32(5), stakePoint: Uint8Array.from([2, ...b32(7)]), stakeMsat: STAKE, feeMsat: FEE, donationMsat: 0n };
  const lock = (count) => ({ paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: STAKE - FEE, claimPk: new Uint8Array(33), refundPk: refundKeyOf(entry.playerPubkey),
    expiration: H, arena: true, claimKeys: seatKeys, threshold: 2, roundId: entry.roundId, fallbackAfter: count + stall });
  const ask = (l, height) => arenaLockMatchesEntry({ lock: l, entry, kind: 'stake', roundId: entry.roundId, seatKeys, threshold: 2, height, expiryBlocks: 3024, stallBlocks: stall, expiryHeight: H });
  assert.match(ask(lock(4700), 4690).why, /not within 12 blocks below the height 4690/, 'a count from beyond the federation\'s height');
  assert.equal(ask(lock(4690), 4690).ok, true);
  assert.match(ask(lock(4870), 4870).why, /fallback height .* 144 or more below its expiration|144 or more are left/, 'made with fewer than 144 blocks to the expiry');
  // a stock lock verified at a height within 144 of the expiry: refused, whatever the lock
  const stock = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: STAKE - FEE, claimPk: b32(1), refundPk: refundKeyOf(entry.playerPubkey), expiration: H };
  assert.equal(lockMatchesEntry({ lock: stock, entry, kind: 'stake', claimPk: b32(1), height: H - 144, expiryBlocks: 3024, expiryHeight: H }).ok, true);
  assert.equal(lockMatchesEntry({ lock: stock, entry, kind: 'stake', claimPk: b32(1), height: H - 143, expiryBlocks: 3024, expiryHeight: H }).ok, false);
  // the void of the expiry-near mark is a void whatever the players: every row refunded, none won
  const entries = Array.from({ length: 25 }, (_, i) => paidEntry(i));
  const t = dayPotTable({ entries, expiryNear: 'chain height 4900, the locks expire at 5000' });
  assert.equal(t.refunded, true);
  assert.ok(t.rows.every((r) => r.payoutMsat === r.netMsat && !r.won));
});
