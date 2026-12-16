// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT settle r2 #1: the protocol reserves are read through round.donationsFor(reserve key), which answers only the OLDEST 5000 rows
// of that key (round.js donationsFor: ORDER BY verified_ms, outpoint LIMIT 5000), and every reserve reader filters the spent rows
// only AFTER that cut (server.js reserveFiguresOf, reserveHeldSats, reserveRows, moves). The reserve key's rows are never deleted
// (no one holds its secret to sign a /donations/read receipt), and every paid round, item purchase and payout change adds one.
// Past 5000 rows every newer payment in is invisible: GET /reserves, the 10 % / 25 % caps of the funding payments (reserveHeldSats)
// and the rows a reserve payout can spend (reserveRows). Once the oldest 5000 are spent, the reserves read 0 for good.
// SAFE BEHAVIOUR asserted: a reserve row paid in after 5000 older ones (spent or not) is still counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex } from '../../arena-protocol/src/hash.js';
import { reserveFigures } from '../src/reserve-book.js';
import { b32 } from './window-fixture.js';
import { joinedWithLock, CLAIM } from './lock-fixture.js';

const RESERVE_KEY = Uint8Array.of(0x02, ...new Uint8Array(32).fill(0xc3));
const FED = b32(0xfe);
const txidOf = (i) => { const t = new Uint8Array(32); t[0] = 0x5a; t[28] = (i >> 24) & 255; t[29] = (i >> 16) & 255; t[30] = (i >> 8) & 255; t[31] = i & 255; return t; };

test('a reserve payment kept after 5000 older reserve rows is still counted in the reserves', async () => {
  const s = await joinedWithLock({ claimKeyFor: () => CLAIM });
  try {
    const round = s.d.round;
    const N = 5000;
    const rows = [];
    for (let i = 0; i < N; i++) rows.push({ outpoint: { txid: txidOf(i), outIdx: 0n }, entryId: s.eid, roundId: s.entry.roundId, federationId: FED,
      recipientPk: RESERVE_KEY, amountMsat: 2000n, contractId: `c${i}`, senderOnContract: false });
    round.db.exec('BEGIN'); round.putDonationOutputs(rows); round.db.exec('COMMIT');
    // the older rows were paid in over earlier days; then today's round pays the reserves 7,000 msat
    round.db.prepare('UPDATE donation_outputs SET verified_ms = 1000 + rowid').run();
    const fresh = { outpoint: { txid: b32(0x77), outIdx: 3n }, entryId: s.eid, roundId: s.entry.roundId, federationId: FED,
      recipientPk: RESERVE_KEY, amountMsat: 7000n, contractId: 'fresh', senderOnContract: false };
    round.putDonationOutputs([fresh]);
    const freshAt = `${toHex(b32(0x77))}:3`;
    assert.equal(round.db.prepare('SELECT count(*) AS n FROM donation_outputs WHERE recipient_pk = ?').get(toHex(RESERVE_KEY)).n, N + 1, 'all rows are in the store');

    // what server.js reserveFiguresOf / reserveHeldSats read: donationsFor(key), then the spent rows dropped. The oldest 5000 were spent by payouts.
    const spent = new Set(rows.map((r) => `${toHex(r.outpoint.txid)}:0`));
    const listed = round.donationsFor(toHex(RESERVE_KEY));
    const unspent = listed.filter((r) => !spent.has(r.outpoint));
    const held = reserveFigures(unspent, { federationId: toHex(FED) }).heldMsat;
    assert.ok(listed.some((r) => r.outpoint === freshAt), `the newest reserve payment is read (read ${listed.length} of ${N + 1} rows)`);
    assert.equal(held, '7000', 'the unspent reserves are the 7,000 msat paid in today');
  } finally { await s.close(); }
});
