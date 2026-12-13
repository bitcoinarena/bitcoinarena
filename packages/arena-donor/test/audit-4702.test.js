// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4702 (wf1489 a20 d0-longrun-donate-3): THE DONOR GOES BLIND FOR GOOD ONCE 500 ROWS IT CANNOT RECEIPT SIT AT THE HEAD OF EVERY SEAT'S LIST.
// gatherDonations asks GET /donations?key=..&since=0 (the bin never passes `since`), a seat answers oldest first (round.js donationsFor: ORDER BY
// verified_ms LIMIT 5000), and the donor reads only the first DONOR_ROWS_PER_SEAT (500) rows of each seat - "the rest wait for the next pass
// (the seats delete what a receipt names, so an honest seat's next rows come up)". A row is deleted only by a read receipt, and a receipt names
// only rows that were redeemed (bin/arena-donor.mjs pass: a federation with no invite - CLOSED records are skipped by invitesFromSeats - is
// never redeemed; a failed redeem or an unrecorded rate is not receipted either). Over a long run (a federation closed while the donor was
// down, its leftover rows) 500 such rows pile up at the head of every honest seat's list and every later donation is never seen again.
// SAFE BEHAVIOUR asserted: a new donation listed by every seat after 500 rows that stay is still gathered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gatherDonations, DONOR_ROWS_PER_SEAT } from '../src/donor.js';

test('a new donation is still gathered when 500 never-receipted rows sit before it on every seat', async () => {
  const CLOSED = 'c1'.repeat(32), OPEN = '0e'.repeat(32);
  const key = '02' + '11'.repeat(32);
  // rows of a closed federation the donor can never redeem, so never receipts, so no seat ever deletes them - oldest first
  const stuck = Array.from({ length: DONOR_ROWS_PER_SEAT }, (_, i) => ({ outpoint: `${i.toString(16).padStart(64, '0')}:0`, federationId: CLOSED, amountMsat: '2000', verifiedMs: 1000 + i }));
  const fresh = { outpoint: `${'f'.repeat(64)}:1`, federationId: OPEN, amountMsat: '50000', verifiedMs: 10_000_000 };
  const seats = Array.from({ length: 7 }, (_, i) => `https://seat${i}.example`);
  const fetcher = async () => new Response(JSON.stringify({ donations: [...stuck, fresh] }), { status: 200 });
  const got = await gatherDonations({ recipientPkHex: key, seats, fetcher });
  console.log('  MEASURED gathered:', JSON.stringify({ total: got.total, federations: [...got.byFederation.keys()].map((f) => f.slice(0, 4)) }));
  assert.ok(got.byFederation.has(OPEN), 'the donation every seat lists after the stuck rows is never seen by the donor (never redeemed, never withdrawn)');
});
