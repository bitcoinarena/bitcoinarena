// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4622 (audit wf20 c0-collusion-entry-1, P7, gap in #4181): fixed by binding the lists to the close - READY marks are signed only
// before cancelReadyCutMs, which is now at most CANCEL_LIST_BOUND_MS after the entry close and never past the market's resolve time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { cancelListId } from '../../arena-protocol/src/cancel-ready.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { carryCancelReady, decideCancels, cancelListAnswer, cancelDecisionMs, cancelReadyCutMs, cancelReadySigns } from '../src/cancel-ready.js';

// COLLUSION CHAIN ON THE VERSION-40 TWO-STEP CANCELS (#4181, rulings #4422/#4425): A FREE OPTION ON A MARKET PICK.
// 7 seats, f = 2. A colluding player hands his pick's cancel on in the last margin before the entry close; four honest seats take it as
// PROVISIONAL, the fifth honest seat was restarting in that margin and never got it. Four signed lists are fewer than 2f + 1 = 5: on the
// honest seats alone the cancel is dropped. The colluding seats (5 and 6) serve their signed lists without the cancel while the market runs.
// The market's decision instant is its resolve time + objection window + MARKET_CUT_GRACE_MS, so the outcome is public long before it.
// THE CHAIN: a list counts whenever it is served - nothing binds it to the close. Once the outcome is public:
//   - the pick LOST: the colluders now serve lists naming the cancel; the next READY pass sees 5 (6) lists, every honest seat marks READY,
//     the cancel stands everywhere at the decision instant - the losing stake comes back, out of the winners' pool;
//   - the pick WON: they never list it; it is dropped everywhere and the pick is paid.
// Every honest seat agrees in both worlds (no split) - which is exactly why nothing flags it.
// Safe behaviour: a provisional cancel's fate is fixed by what the seats listed by (about) the close, so it is the same whatever the
// colluders do after the outcome is public.
const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x21);
const sessionSk = b32(0x55), sessionPk = ed25519.getPublicKey(sessionSk);
const ENTRY = encodeEntryContract({ roundId: RID, playerPubkey: b32(0x31), sessionPubkey: sessionPk, stakeCommitment: b32(0x32), stakeMsat: 1000000n,
  feeMsat: 1000n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x33), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0x34),
  stakeLockOutpoint: { txid: b32(0x44), outIdx: 4n }, feeLockOutpoint: { txid: b32(0x45), outIdx: 4n }, claimKeyAttestationRef: b32(0x35) });
const EID = b32(0x77);
const SIG = ed25519.sign(cancelId({ roundId: RID, entryId: EID }), sessionSk);
// entry close at 60 s, an objection window of 10 min (no manifest terms: the decision is close + window + grace)
const CONTRACT = { entryCloseMs: 60000n, objectionWindowMs: 600000n };

function seat(i, pubs, secrets, holdsProvisional) {
  const held = [], prov = holdsProvisional ? [{ entryId: EID, signature: SIG }] : [], marks = [];
  let decided = false;
  return {
    pubkey: pubs[i], identity: { secret: secrets[i] },
    signerNodes: () => pubs,
    entry: (id) => (toHex(id) === toHex(EID) ? ENTRY : null),
    cancelsOf: () => held, provisionalCancelsOf: () => prov, cancelReadyMarks: () => marks,
    putCancelReady: (m) => { if (!marks.some((x) => toHex(x.seat) === toHex(m.seat) && toHex(x.entryId) === toHex(m.entryId))) marks.push(m); },
    cancelsDecided: () => decided, markCancelsDecided: () => { decided = true; },
    cancelled: (id) => held.some((c) => toHex(c.entryId) === toHex(id)),
    putCancel: (c) => { held.push(c); return true; },
  };
}

async function world(pickLost) {
  const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => b32(0x10 + n));
  const pubs = secrets.map((s) => schnorr.getPublicKey(s));
  const honest = [0, 1, 2, 3, 4];
  const seats = honest.map((i) => seat(i, pubs, secrets, i < 4));   // seat 4 was restarting in the margin: it holds nothing
  const url = (i) => `http://seat${i}`;
  let outcomePublic = false;
  const colluderList = (i) => {
    const naming = outcomePublic && pickLost;
    const items = naming ? [{ entryId: EID, signature: SIG, provisional: true }] : [];
    return { round: toHex(RID), cancels: items.map((x) => ({ entry: toHex(x.entryId), signature: toHex(x.signature), provisional: true })),
      seat: toHex(pubs[i]), listSig: toHex(schnorr.sign(cancelListId(RID, items), secrets[i])), ready: [] };
  };
  const fetcher = async (u) => {
    const i = Number(String(u).match(/seat(\d)/)[1]);
    const body = i >= 5 ? colluderList(i) : cancelListAnswer(seats[i], RID);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const peersOf = (i) => [0, 1, 2, 3, 4, 5, 6].filter((j) => j !== i).map(url);
  // the READY passes of close + 1 s .. close + 3 min: the market is still open to its outcome - 4 lists, nobody READY
  // (each pass signs or not as the seat's scheduler decides it, server.js cancelReadyPasses: cancelReadySigns at the pass's start)
  const close = Number(CONTRACT.entryCloseMs);
  for (const t of [1000, 3000, 10000]) for (const i of honest)
    await carryCancelReady({ round: seats[i], roundIdBytes: RID, peers: peersOf(i), fetcher, sign: cancelReadySigns(CONTRACT, null, close + t) });
  const readyBeforeOutcome = seats.map((s) => s.cancelReadyMarks().length);
  // the outcome is public (the market resolved); the colluders act on it; the every-5-min passes run until the decision instant
  outcomePublic = true;
  for (const t of [300000, 600000]) for (const i of honest)
    await carryCancelReady({ round: seats[i], roundIdBytes: RID, peers: peersOf(i), fetcher, sign: cancelReadySigns(CONTRACT, null, close + t) });
  const at = cancelDecisionMs(CONTRACT, null) + 10;
  for (const i of honest) {
    const d = await decideCancels({ round: seats[i], roundIdBytes: RID, contract: CONTRACT, manifest: null, peers: peersOf(i), fetcher, nowMs: at });
    assert.equal(d.ok, true);
  }
  return { readyBeforeOutcome, stands: seats.map((s) => s.cancelled(EID)) };
}

test('two colluding seats + a colluding player: a provisional cancel\'s fate must not be chosen after the market\'s outcome is public', async () => {
  const won = await world(false);
  const lost = await world(true);
  console.log('  wf20-c0-collusion-entry-1:', JSON.stringify({ won, lost }));
  assert.deepEqual(won.readyBeforeOutcome, [0, 0, 0, 0, 0], 'no honest seat was READY while the outcome was open');
  assert.equal(new Set(won.stands).size, 1);
  assert.equal(new Set(lost.stands).size, 1);
  assert.deepEqual(lost.stands, won.stands,
    `the cancel's fate followed the colluders' post-outcome lists: pick won -> cancel stands ${JSON.stringify(won.stands)}, pick lost -> ${JSON.stringify(lost.stands)} (a free option: a losing stake refunded, a winning pick paid)`);
});

test('kanban #4622: the READY cut lies within CANCEL_LIST_BOUND_MS of the close and never past the market\'s resolve time', () => {
  const c = { entryCloseMs: 60000n, objectionWindowMs: 600000n, protocolVersion: 40 };
  assert.equal(cancelReadyCutMs(c, null), 60000 + 240000);
  const terms = (resolveAfterCloseMs) => ({ marketTerms: { resolveAfterCloseMs, deadlineAfterResolveMs: 3600000n } });
  assert.equal(cancelReadyCutMs(c, terms(120000n)), 60000 + 120000, 'the resolve time bounds the cut');
  assert.ok(cancelReadyCutMs(c, terms(120000n)) < cancelDecisionMs(c, terms(120000n)));
  assert.equal(cancelReadySigns(c, terms(0n), 61000), false, 'a market resolving at its close signs no mark after it');
});
