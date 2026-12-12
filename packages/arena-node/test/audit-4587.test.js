// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4587 (audit wf20 c0-seat-entry-1, P4, gap in #4181): fixed by the READY cut - marks are signed only before cancelReadyCutMs, and
// the decisive pass of decideCancels signs none, so a list served late tips no seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { cancelListId } from '../../arena-protocol/src/cancel-ready.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { carryCancelReady, decideCancels, cancelListAnswer, cancelDecisionMs, cancelReadyCutMs } from '../src/cancel-ready.js';

// GAP IN #4181 (version 40 two-step cancels, rulings #4422/#4425): ONE SEAT WITHHOLDS ITS SIGNED CANCEL LIST UNTIL THE DECISION INSTANT AND
// SPLITS THE HONEST SEATS' TABLES FOR GOOD.
// 7 seats, f = 2. Four honest seats hold a provisional cancel (a late hand-on did not reach the other two before the close). Four signed lists
// are fewer than 2f + 1 = 5, so in every READY pass between the close and the decision instant no honest seat turns READY - they agree: dropped.
// The one malicious seat (seat 6) serves its own, validly signed list naming the cancel only from the decision instant on. Each honest seat's
// decisive pass (decideCancels -> carryCancelReady) now sees 5 lists, signs its own READY mark IN THAT SAME PASS and counts it at once: the
// seats that decide first see 1, 2, 3, 4 marks and drop the cancel, the later ones reach f + 1 marks, mark too, and reach 2f + 1 - it stands.
// decideCancels runs once per round per seat, so the split is final: two market tables, neither at the settlement threshold without the
// attacker - every payout of the market waits for the lock expiry (or the attacker picks which table settles).
// Safe behaviour: every honest seat ends with the same table.
const b32 = (n) => new Uint8Array(32).fill(n);
const RID = b32(0x21);
const sessionSk = b32(0x55), sessionPk = ed25519.getPublicKey(sessionSk);
const ENTRY = encodeEntryContract({ roundId: RID, playerPubkey: b32(0x31), sessionPubkey: sessionPk, stakeCommitment: b32(0x32), stakeMsat: 1000000n,
  feeMsat: 1000n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x33), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0x34),
  stakeLockOutpoint: { txid: b32(0x44), outIdx: 4n }, feeLockOutpoint: { txid: b32(0x45), outIdx: 4n }, claimKeyAttestationRef: b32(0x35) });
const EID = b32(0x77);
const SIG = ed25519.sign(cancelId({ roundId: RID, entryId: EID }), sessionSk);
const CONTRACT = { entryCloseMs: 60000n, objectionWindowMs: 0n };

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

test('gap in #4181: a seat withholding its signed cancel list until the decision instant splits the honest seats\' tables', async () => {
  assert.equal(decodeEntryContract(ENTRY).sessionPubkey.length, 32);
  const secrets = [1, 2, 3, 4, 5, 6, 7].map((n) => b32(0x10 + n));
  const pubs = secrets.map((s) => schnorr.getPublicKey(s));
  const seats = [0, 1, 2, 3, 4, 5].map((i) => seat(i, pubs, secrets, i < 4));
  const url = (i) => `http://seat${i}`;
  let release = false;
  const attackerList = () => {
    const items = release ? [{ entryId: EID, signature: SIG, provisional: true }] : [];
    return { round: toHex(RID), cancels: items.map((x) => ({ entry: toHex(x.entryId), signature: toHex(x.signature), provisional: true })),
      seat: toHex(pubs[6]), listSig: toHex(schnorr.sign(cancelListId(RID, items), secrets[6])), ready: [] };
  };
  const fetcher = async (u) => {
    const i = Number(String(u).match(/seat(\d)/)[1]);
    const body = i === 6 ? attackerList() : cancelListAnswer(seats[i], RID);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const peersOf = (i) => [0, 1, 2, 3, 4, 5, 6].filter((j) => j !== i).map(url);
  // the READY passes from the close to the decision instant: honest seats only see 4 lists - nobody turns READY
  for (let k = 0; k < 3; k++) for (const i of [0, 1, 2, 3, 4, 5]) await carryCancelReady({ round: seats[i], roundIdBytes: RID, peers: peersOf(i), fetcher });
  const readyBefore = seats.map((s) => s.cancelReadyMarks().length);
  assert.deepEqual(readyBefore, [0, 0, 0, 0, 0, 0]);
  // the decision instant: the attacker now serves its signed list; the seats decide one after another (each when its settlement gets there)
  release = true;
  const at = cancelDecisionMs(CONTRACT, null) + 10;
  for (const i of [0, 1, 2, 3, 4, 5]) {
    const d = await decideCancels({ round: seats[i], roundIdBytes: RID, contract: CONTRACT, manifest: null, peers: peersOf(i), fetcher, nowMs: at });
    assert.equal(d.ok, true);
  }
  const after = seats.map((s) => s.cancelled(EID));
  // the READY cut lies between the entry close and the decision instant
  const cut = cancelReadyCutMs(CONTRACT, null);
  assert.ok(cut > Number(CONTRACT.entryCloseMs) && cut < cancelDecisionMs(CONTRACT, null));
  console.log('  audit-4587:', JSON.stringify({ readyBefore, marks: seats.map((s) => s.cancelReadyMarks().length), after }));
  assert.equal(new Set(after).size, 1, `the honest seats decided different tables for good: ${JSON.stringify(after)}`);
});
