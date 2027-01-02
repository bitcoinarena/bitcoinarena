// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// au1-file-u42: co-signers of a HIGHER federation sign a proposal's payout though their own records say the lower one pays it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, FED, NODE_KEYS, DEAL, KEY } from './reserve-payout-fixture.js';

const LOW = 'a1'.repeat(32);   // sorts before FED: its own guardian seats, none of them a guardian of FED
const OTHERS = Array.from({ length: 7 }, (_, i) => (i + 1).toString(16).padStart(2, '0').repeat(32));
const lowRows = [{ outpoint: `${'e1'.repeat(32)}:0`, amountMsat: '150000000', verifiedMs: 1 }];

test('au1-file-u42-3 one proposal is not paid a second time from another federation by one guardian of that federation', async () => {
  // THE HIGHER FEDERATION (FED). Seats 1-6 are honest and hold both federations' reserves. Seat 0 is the changed one: it leaves LOW out
  let b;
  const peersOf = (i) => b.seats.filter((_, j) => j !== i).map((o) => ({ commit: (x) => o.api.commit(x), share: (x) => o.api.share(x) }));
  b = world({ more: (i) => ({
    reserveRows: (fed) => (fed === LOW ? (i === 0 ? [] : lowRows) : b.reserveRows),
    guardians: () => new Map([[FED, { members: NODE_KEYS, key: KEY, needed: 5, signer: { id: i + 1, share: DEAL.shares[i].share }, peers: peersOf(i) }],
      ...(i === 0 ? [] : [[LOW, { members: OTHERS, key: KEY, needed: 5, signer: null, peers: [] }]])]),
  }) });
  // an honest guardian of FED opens nothing: LOW covers the proposal, so LOW pays it
  for (let i = 1; i < 7; i++) await b.seats[i].api.round({ height: 500 + 2 * i });
  assert.equal(b.fed.submits.length, 0, 'honest seats of FED plan nothing');
  // THE LOWER FEDERATION, its own seats (a world of their own): its coordinator pays the proposal, once
  const a = world({ rows: [150000000n] });
  await a.seats[0].api.round({ height: 500 });
  // seat 0 of FED, at its turn, before LOW's record reaches FED
  const own = await b.seats[0].api.round({ height: 500 });
  const paid = a.fed.payments.length + b.fed.payments.length;
  console.log('seat 0 of the higher federation:', JSON.stringify(own), 'gateway payments for one proposal:', paid,
    'co-signers of FED:', b.seats.slice(1).map((s) => s.api.stateOf('aa'.repeat(32))?.state ?? null));
  assert.equal(b.fed.payments.length, 0, 'no co-signer of FED signs: its own records say LOW pays this proposal');
});
