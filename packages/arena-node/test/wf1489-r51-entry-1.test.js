// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r51 entry-1 (gap in #1692 / beyond the accepted #3772 delay): a player who dealt a refused round R2's handout and locked, and never
// entered, is owed his stake back by the return door. No entry names his lock, so a stranger copies his public A0 and player key into a forged
// handout of a live round R1 of the same committee (same claim key; cut to open at one seat, as #2390 / a8-3-1), posts a lockless R1 entry naming
// the victim's lock outpoint (entries carry no player signature) and hands the victim's public lock fields to POST /lock for it. The copy is the
// first namer (#1692's rule), so the seat verifies the victim's lock as the stranger's stake: POST /refused-lock is refused there for good
// ("stakes an entry"), not only while R1's lock doors are open (#3772). SAFE: the refused-round lock comes back at every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, openLockRound, lockAndPlay } from './lock-round-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { rand, secretScalar, b32 } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const modInv = (a, m) => { let [r0, r1, s0, s1] = [((a % m) + m) % m, m, 1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return ((s0 % m) + m) % m; };

// a handout for `roundId` with the player's A0 and player key, that opens at the seat with key `seatPk` only (as audit-entry-a8-3-1's)
async function forgeFor(player, roundId, seatPk) {
  const mine = player.shares.find((s) => toHex(s.signerNodePubkey) === toHex(seatPk));
  const x = BigInt(mine.signerNode);
  const s = scalarFrom32(rand(32)) % FIELD;
  const higher = Array.from({ length: player.needed - 2 }, () => feldmanGroup.pointFromScalar(scalarFrom32(rand(32)) % FIELD));
  const terms = [{ point: feldmanGroup.pointFromScalar(s), coefficient: 1n }, { point: player.commitments[0], coefficient: FIELD - 1n }];
  higher.forEach((C, k) => { let p = 1n; for (let j = 0; j < k + 2; j++) p = (p * x) % FIELD; terms.push({ point: C, coefficient: (FIELD - p) % FIELD }); });
  const D = feldmanGroup.combinePoints(terms);
  const C1 = feldmanGroup.combinePoints([{ point: D, coefficient: modInv(x, FIELD) }]);
  const e = secretScalar();
  const shares = [];
  for (const sh of player.shares) shares.push(toHex(sh.signerNodePubkey) === toHex(seatPk)
    ? { ...sh, sealed: await sealShare({ value: s, signerNode: sh.signerNode, signerNodePubkey: sh.signerNodePubkey, ephemeralSecret: e, curve: feldmanGroup }) }
    : sh);
  return { roundId, playerPubkey: player.playerPubkey, ephemeralPubkey: feldmanGroup.pointX(e), needed: player.needed,
    commitments: [player.commitments[0], C1, ...higher], shares };
}
const player = (name, n) => ({ name, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

test('wf1489-r51-entry-1: a stranger\'s lockless copy in a live round does not hold back a refused-round player\'s stake return', { timeout: 180000 }, async () => {
  // R1: the live round (w). R2: an older round of the same two seats (same committee, same claim key), its entries closed long ago
  const w = await lockRound({});
  try {
    const r2 = await openLockRound(w, { endMs: testNow() + 3000 - 400000 });
    const base = (d) => `http://127.0.0.1:${d.port}`;
    assert.equal(toHex(r2.claimPk), toHex(w.claimPk), 'the two rounds of one committee share the claim key');
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // an honest R1 entry, only to read the shape (fee) of an R1 entry
    const honest = await lockAndPlay(w, player('h', 0x51), { noMarks: true });

    // THE VICTIM: dealt R2's handout and locked his stake for R2, never entered (R2 closed) - his lock is due back by the return door
    const key = rand(32); const e = rand(32);
    const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: r2.c.nodes, roundId: r2.rid, playerPubkey: key,
      ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD),
      needed: w.needed, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const dealtAt = [];
    for (const d of w.nodes) { const r = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); dealtAt.push([r.status, (await r.text()).slice(0, 100)]); }
    const outpoint = { txid: rand(32), outIdx: 0n };
    const fields = { paymentImage: { kind: 'point', bytes: dealt.handout.commitments[0] }, amountMsat: honest.fields.amountMsat, claimPk: w.claimPk,
      refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
    await w.port.put(outpoint, fields);
    const op = `${toHex(outpoint.txid)}:${outpoint.outIdx}`;

    // THE STRANGER: copies the victim's public A0 and player key into an R1 handout that opens at seat b, and posts a lockless R1 entry
    // naming the victim's R2 lock outpoint as its stake lock - no sat of its own, no key of the victim's
    const forged = await forgeFor(dealt.handout, w.rid, w.b.round.pubkey);
    const fh = await fetch(`${base(w.b)}/handout`, { method: 'POST', body: encodeHandout(forged) });
    const fhText = (await fh.text()).slice(0, 160);
    const strangerSession = ed25519.utils.randomSecretKey();
    const copy = { ...honest.entry, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(strangerSession), stakeCommitment: rand(32),
      vssSharesRef: handoutId(forged), stakePoint: dealt.handout.commitments[0], feePreimage: rand(32),
      stakeLockOutpoint: outpoint, feeLockOutpoint: { txid: rand(32), outIdx: 1n } };
    const fe = await fetch(`${base(w.b)}/entry`, { method: 'POST', body: encodeEntryContract(copy) });
    const feText = (await fe.text()).slice(0, 160);
    const copyHeld = !!w.b.round.entry(entryId(copy));
    // ...and hands the victim's R2 lock (every field public at the return door and the explorer) to seat b's POST /lock as the copy's stake:
    // the copy is the first entry naming that outpoint (#1692's rule), the claim key is the committee's, the image the copied A0, the refund
    // key the copied player key's - seat b verifies it as the stranger's stake
    const lk = await fetch(`${base(w.b)}/lock?entry=${toHex(entryId(copy))}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
    const lkText = (await lk.text()).slice(0, 200);
    const hand = async (d) => { const r = await fetch(`${base(d)}/refused-lock?round=${toHex(r2.rid)}`, { method: 'POST', body: JSON.stringify({ outpoint: op, fields: lockFieldsToJson(fields) }) }); return [r.status, (await r.text()).slice(0, 220)]; };
    // THE VICTIM asks for his refused R2 stake back at both seats while R1 is open...
    const during = [await hand(w.a), await hand(w.b)];
    // ...and again long after R1's entries (and lock doors) closed - #3772's accepted delay would be over by now
    skipTo(Number(w.c.entryCloseMs) + 3600000);
    const after = [await hand(w.a), await hand(w.b)];
    const facts = { dealtAt: dealtAt.map((x) => x[0]), forgedHandout: [fh.status, fhText.length], copyEntry: [fe.status], copyHeld, copyAtA: !!w.a.round.entry(entryId(copy)),
      lock: [lk.status, lkText, !!w.b.round.stakeLock(entryId(copy))], during, after,
      keptA: !!w.a.round.refusedLockAt(op), keptB: !!w.b.round.refusedLockAt(op) };
    console.log('  FACTS wf1489-r51-entry-1:', JSON.stringify(facts));
    assert.equal(during[0][0], 201, `seat a keeps the victim's refused-round lock for its return: ${during[0][1]}`);
    assert.equal(after[1][0], 201,
      `an hour after R1 closed seat b still refuses the victim's refused-round lock (${after[1][1]}): a stranger's copy in R1 (no player signature, handout ${fh.status}, entry ${fe.status}) took it as its stake (${lk.status}), so the 2-of-2 return never gathers and the victim's stake waits for the lock's expiry`);
  } finally { await w.close(); }
});
