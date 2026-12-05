// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-seat-gossip-1: ONE GUARDIAN SEAT'S GET /reserves ROW AT A PAYOUT'S CHANGE OUTPOINT FREEZES THAT PAYOUT AT EVERY HONEST SEAT.
//
// A reserve payout's transaction pays its change back to the reserve key at output 1 (output winners.length for a leaderboard), as the
// same pre-expired contract a donation output is (stake-lock settle; donationContractFields). The payout's record step keeps that change
// row with keepRow = round.putDonationOutputsOnce, which THROWS when the outpoint is already kept with another contract_id - and the throw
// undoes the whole step (kanban #1156). But reservePeerPass (server.js) keeps any row one network seat lists in GET /reserves?all=1 once the
// federation holds a contract to the reserve key for that amount at that outpoint (reserve-book.js verifyPeerReserveRow) - with
// contract_id = the federation's raw contract id. So one malicious guardian seat (the coordinator whose turn it is, which submits the
// transaction and holds its record back for one reserve pass, or any seat that lists the change before a seat learns the record) lists
// `${txid}:1` with the change amount: every honest seat that took it can never keep the payout's SENT/PAID record (nor the expiry path's
// "its transaction is in the federation" step) - the record stays PLANNED/none there for good, a leaderboard's winner rows are never booked,
// and a SENT whose gateway never pays is never refunded by those seats.
//
// Safe behaviour asserted: a row a PEER listed (peer: true) at the change outpoint, with the same federation, key and amount, does not
// stop this seat from keeping the payout's real record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as rp from '../src/reserve-payout.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { verifyPeerReserveRow } from '../src/reserve-book.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { world, FED, KEY, PROPOSAL } from './reserve-payout-fixture.js';

const { PAYOUT } = rp;

test('q93-1: a peer-listed reserve row at a payout\'s change outpoint does not freeze the payout record at an honest seat', async () => {
  // seat 6 keeps its payout rows in a real store, as server.js does (keepRow: round.putDonationOutputsOnce)
  const round6 = new Round(openStore(':memory:'));
  const w = world({ more: (i) => (i === 6 ? { keepRow: (row) => round6.putDonationOutputsOnce([row]) } : {}) });
  // the coordinator's turn: the payout is planned, signed, handed to the federation and SENT; seat 6 (not asked to commit) holds no record yet
  await w.seats[0].api.round({ height: 500 });
  const s6 = w.seats[6];
  assert.equal(s6.api.stateOf(PROPOSAL), null);
  const sent = s6.inbox.find((x) => x.state === PAYOUT.SENT);
  assert.ok(sent && sent.txid, 'the coordinator handed on a SENT record');
  const change = BigInt(sent.plan.changeMsat);
  assert.ok(change > 0n, 'the payout has change');

  // THE MALICIOUS SEAT'S GET /reserves?all=1 row: the real change outpoint, its real amount, a round and entry of its choosing
  const listed = { outpoint: `${sent.txid}:1`, roundId: 'ab'.repeat(32), entryId: 'cd'.repeat(32), amountMsat: String(change), image: null };
  // the federation as seat 6's port reads it: a contract's id is its fields' (key, amount, expiration; the zero image), as the stock client hashes them
  const idOf = (keyHex, msat, exp) => `contract:${keyHex}:${msat}:${exp}`;
  const port = {
    status: async (at) => { const c = w.fed.contracts.get(`${toHex(at.txid)}:${at.outIdx}`);
      return { blockCount: w.fed.height, stored: c && !c.spent ? { contractId: idOf(c.key, c.msat, c.expiration) } : null }; },
    contractId: async (f) => (f.paymentImage.bytes.every((b) => b === 0) ? idOf(toHex(f.claimPk), BigInt(f.amountMsat), f.expiration) : 'keyed'),
  };
  // reservePeerPass: verified with the federation, then kept (round.putDonationOutputs) - as server.js does
  const v = await verifyPeerReserveRow({ row: listed, port, reserveKey: KEY, federationId: fromHex(FED) });
  assert.equal(v.ok, true, `the federation vouches for the change contract: ${v.why}`);
  round6.putDonationOutputs([v.row]);

  // now the coordinator's record reaches seat 6
  const r = await s6.api.learn(sent);
  assert.equal(r.ok, true, `seat 6 could not keep the real payout record: ${r.why}`);
  assert.equal(s6.api.stateOf(PROPOSAL)?.state, PAYOUT.SENT);
  // and the PAID that follows
  await w.deliver();
  assert.equal(s6.api.stateOf(PROPOSAL)?.state, PAYOUT.PAID, 'seat 6 reaches PAID like every other seat');
  void schnorr;
});
