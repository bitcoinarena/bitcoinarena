// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE "NOBODY RIGHT" CASE OF attested-settlement.test.js, its own file (kanban #3919: the file ran 193 s against a 180 s budget).
// AN ATTESTED ROUND'S DOOR AND ITS SETTLEMENT, ON TWO SIGNER NODES AND THE FAKE FEDERATION (§0A.7a;
// 2026-10-07, plan 777):
//   - the door: an attestation before the round's entries close, or one observed before they closed, refused by name;
//   - final 600 s after the first standing attestation: inside it nothing settles, and a contradiction makes it DISPUTED;
//   - past it the seats settle the pari-mutuel table by themselves (the sweep): the losers' stake locks and every fee lock
//     claimed, each winner paid its share of the losing pool to its own key, the seats their §22A fee; the winners' own
//     stake locks not claimed;
//   - nobody right: only the fee locks are claimed;
//   - no attestation at all: nothing is claimed;
//   - a contradiction after the settlement is held as proof and undoes nothing: the round stays FINAL (kanban #1151).
import { DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, openLockRound, lockAndPlay, standing } from './lock-round-fixture.js';
import { marketExpiryBlocks } from '../../arena-protocol/src/lock-expiry.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow, closePickRound } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { encodeAttestation, pariMutuelTable } from '../../arena-protocol/src/attested.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId, splitDonation } from '../../arena-protocol/src/donation.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { ed25519 } from '@noble/curves/ed25519.js';

import { MARKET, MARKET_OUTCOMES as OUTCOMES } from './plugins/market/index.js';
// kanban #5839: the seats' attested sweep every 100 ms, not the 5 s a seat runs (read at serve; unset on a seat)
process.env.ARENA_ATTESTED_SWEEP_MS = '100';
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 1_000_000n;
// ITS ENTRIES OPEN FROM THE COMMITTEE UNTIL HALF A SECOND BEFORE ITS START (the fixture's 60.5 s), so a test has time to pick
const ROUND = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
const [A0, A1, A2] = MARKET.attestors;
const WINDOW_MS = 600000;
const player = (n) => ({ ...LOSER, name: `p${n}`, key: b32(0x40 + n), worldSecret: b32(0) });
const signedBy = (body, by) => ({ ...body, signatures: by.map((a) => attestorSign(a, body)) });
const post = async (d, rid, a) => { const r = await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`, { method: 'POST', body: encodeAttestation(a) }); return `${r.status} ${(await r.text()).trim()}`; };
const outcome = async (d, rid) => (await fetch(`http://127.0.0.1:${d.port}/outcome?round=${toHex(rid)}`)).json();
const attestBoth = async (w, outcomeIx, by = [A0, A2], at = w.c.entryCloseMs + 1n) => Promise.all(w.nodes.map((d) => post(d, w.rid, signedBy({ roundId: w.rid, outcome: outcomeIx, observedAtMs: at }, by))));
/** The settlement as the seats' sweep makes it, waited for on the fake clock past the window (up to 20 s of real time). */
async function settledBySweep(w, ms = 20000) {
  let got;
  for (const stop = Date.now() + ms; Date.now() < stop; await wait(250)) {
    got = await standing(w.a, w);
    if (got.state === 'ACCEPTED') return got;
  }
  return got;
}
const sum = (xs) => xs.reduce((t, x) => t + x, 0n);
/** Watches the seat's own sweep on this round, from before its attestation. The function it answers waits for the sweep's next
 *  answer from then on, or with `state` for an answer of that state since the watch began: a VOID round is asked only once. */
function sweepOf(d, rid) {
  const { settle } = d.settlements;
  let answers = 0;
  const states = new Set();
  d.settlements.settle = async function (r, ...rest) {
    const got = await settle.call(this, r, ...rest);
    if (toHex(r) === toHex(rid)) { answers += 1; states.add(got.state); }
    return got;
  };
  return async (state = null) => {
    for (let turns = 0, from = answers; state ? !states.has(state) : answers === from; turns++) { assert.ok(turns < 1000, 'the seat\'s sweep never asked to settle this round'); await wait(10); }
    d.settlements.settle = settle;
  };
}

async function marketRound(w, picks, { open = false } = {}) {
  const r = open ? await openLockRound(w, { stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000 }) : w;
  if (open) skipTo(Number(r.c.committeeTimeMs) + 100);
  const target = { network: NETWORK, game: MARKET.registration.donationSet };
  const played = [];
  for (const [i, pick] of picks.entries()) played.push(await lockAndPlay(r, player(i + (open ? 30 : 0)), { noMarks: true, pick }));
  return { r, played };
}

test('nobody right: nothing is claimed, the fees neither, every stake back at once; a contradiction: VOID, every stake back at once; no attestation: nothing claimed', async () => {
  const w = await lockRound({ stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000, serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  try {
    // NOBODY PICKED "below 90k"
    const { played } = await marketRound(w, [0, 1]);
    await closePickRound(w);
    const turnW = sweepOf(w.a, w.rid);
    await attestBoth(w, 2);
    skipTo(Number((await outcome(w.a, w.rid)).finalAtMs) + 100);
    // REFUND THE FEES TOO (2026-10-09): nothing is claimed - no stake lock, no fee lock - and every stake
    // comes back by the return door at once, with no settlement to wait for; every fee lock at its expiry
    await turnW();                                            // the seat's sweep has had its turn at it, past the window
    const nothing = await w.a.settlements.settle(w.rid);
    const back = await Promise.all(played.map((e) => fetch(`http://127.0.0.1:${w.a.port}/forfeit?round=${toHex(w.rid)}&entry=${toHex(e.eid)}`).then(async (r) => `${r.status}`)));
    const nobody = { settle: nothing.state || (nothing.ok ? 'ok' : 'refused'), why: nothing.why, refunded: (await outcome(w.a, w.rid)).table.refunded, stakeBack: back };
    console.log('  NOBODY RIGHT:', JSON.stringify(nobody));
    assert.notEqual(nothing.state, 'ACCEPTED', 'a settlement moved money when nobody was right');
    assert.equal(nobody.refunded, true);
    for (const e of played) {
      assert.ok((await w.port.status(e.outpoint)).stored, 'a stake lock was claimed when nobody was right');
      if (e.feeOutpoint) assert.ok((await w.port.status(e.feeOutpoint)).stored, 'a fee lock was claimed when nobody was right');
    }
    assert.deepEqual(back, played.map(() => '200'), 'a stake did not come back at once when nobody was right');

    // A CONTRADICTION INSIDE THE WINDOW
    const { r: r2, played: r2Played } = await marketRound(w, [0, 1], { open: true });
    await closePickRound(r2);
    const turn2 = sweepOf(r2.a, r2.rid);
    await attestBoth(r2, 0);
    const contra = await post(r2.a, r2.rid, signedBy({ roundId: r2.rid, outcome: 1, observedAtMs: r2.c.entryCloseMs + 2n }, [A1, A2]));
    // AN ATTESTOR POSTS TO EVERY SEAT: each seat decides the refund on its own record
    await post(r2.b, r2.rid, signedBy({ roundId: r2.rid, outcome: 1, observedAtMs: r2.c.entryCloseMs + 2n }, [A1, A2]));
    skipTo(Number(r2.c.entryCloseMs) + 2 * WINDOW_MS);
    await turn2('VOID');
    const disputed = await outcome(r2.a, r2.rid);
    const held2 = await r2.a.settlements.settle(r2.rid);
    const s2 = await standing(r2.a, r2);
    console.log('  DISPUTED:', JSON.stringify({ contradiction: contra.slice(0, 3), state: disputed.state, settle: held2.state, why: held2.why, settlement: s2.state || 'none' }));
    assert.equal(disputed.state, 'DISPUTED');
    // A CONTRADICTION VOIDS THE ROUND: nothing settles, every stake comes back at once
    assert.equal(held2.state, 'VOID');
    assert.match(held2.why, /contradicted themselves/);
    assert.notEqual(s2.state, 'ACCEPTED');
    const back2 = await Promise.all(r2Played.map((e) => fetch(`http://127.0.0.1:${r2.a.port}/forfeit?round=${toHex(r2.rid)}&entry=${toHex(e.eid)}`).then(async (r) => (r.status === 200 ? '200' : `${r.status} ${(await r.text()).slice(0, 200)}`))));
    console.log('  CONTRADICTION BACK:', JSON.stringify(back2));
    assert.deepEqual(back2, r2Played.map(() => '200'), 'a stake did not come back at once on a contradiction');

    // NO ATTESTATION AT ALL
    const { r: r3 } = await marketRound(w, [0, 2], { open: true });
    await closePickRound(r3);
    const held3 = await r3.a.settlements.settle(r3.rid);
    console.log('  NO OUTCOME:', JSON.stringify({ settle: held3.state, why: held3.why }));
    assert.equal(held3.state, 'HELD');
    assert.match(held3.why, /no outcome attested: nothing is settled, and its locks expire back to their players/);
  } finally { await w.close(); }
});
