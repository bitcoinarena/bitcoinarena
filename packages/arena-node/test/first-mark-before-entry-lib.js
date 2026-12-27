// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// a22 g6s0x1-differ-play (kanban #6135), shared by -7 (the attack) and -8 (its control). As -lib3.js, plus a further 30 s after the close and
// the seats' own answer about the round's settlement. A staked round of seven honest seats, all up. One player enters, signs one on-time first
// mark at seat 0 only, and walks away. The ONE difference between the two runs is `entryAt`: the seats the player's client posts his
// handout, entry and locks to before the mark.
// WHAT IS NOT COMPARED: the seats' later §13C 'VOID' - this fixture publishes no transcript, so past its window every signed result reads VOID,
// in the control as well (measured by -6). The signed results themselves are compared.
import assert from 'node:assert/strict';
import { lockAfterClose, recordsOf, contractFor, say, wait, rand, b32, secretScalar, STAKE, LOSER, GENESIS_HASH, wordsAt, NEEDED,
  ed25519, feldmanGroup, encodeEntryContract, entryId, dealHandout, encodeHandout, handoutId, FIELD, scalarFrom32, batchId, encodeCheckpoint, checkpointId, joinSigned,
  NO_PREVIOUS, seedWordForEntry, entryFeeMsat, netStakeMsat, refundKeyOf, lockFieldsToJson, init, step, stateHash, toHex, sha256 } from './five-of-seven-fixture.js';
import { lockRound } from './lock-round-fixture.js';
import { loaded, bedFrom } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { signedBatchOf } from '../../arena-protocol/src/batch.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';

export async function walkAway(entryAt) {
  const shape = contractFor([b32(1), b32(2)], 800n, []);
  const span = Number(roundEndMs(shape) - BigInt(shape.entryCloseMs));
  const r = await lockRound({ n: 7, endMs: testNow() + span + 90000 });
  const w = { signerNodes: r.nodes, locks: r.port, c: r.c, rid: r.rid, up: new Set([0, 1, 2, 3, 4, 5, 6]), randomness: r.randomness };
  try {
    if (testNow() <= Number(w.c.committeeTimeMs)) skipTo(Number(w.c.committeeTimeMs) + 500);
    const leftMs = Number(w.c.entryCloseMs) - testNow();
    assert.ok(leftMs > 5000, `setup: the entry is open for ${leftMs} ms more`);
    const preimage = secretScalar(), e = rand(32), session = ed25519.utils.randomSecretKey();
    const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: LOSER.key,
      ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
      coefficients: Array.from({ length: NEEDED - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: NEEDED, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const outpoint = { txid: rand(32), outIdx: 0n }, feeSecret = rand(32), feeOutpoint = { txid: rand(32), outIdx: 1n };
    const entry = { roundId: w.rid, playerPubkey: LOSER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: sha256(preimage), stakeMsat: STAKE, feeMsat: entryFeeMsat(STAKE), donationMsat: 0n,
      joinTick: 0, worldSecret: LOSER.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
      feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a) };
    const eid = entryId(entry);
    const claimPk = r.claimPk, refundPk = refundKeyOf(LOSER.key), expiration = w.locks.height + 200;
    const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk, refundPk, expiration };
    const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk, refundPk, expiration };
    await w.locks.put(outpoint, fields);
    await w.locks.put(feeOutpoint, feeFields);
    const st = loaded(init(seedWordForEntry(entry, w.randomness)));
    for (let t = 0; t < 60; t++) step(st, ...wordsAt(t));
    const b1 = { roundId: w.rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: 60 }, (_, t) => wordsAt(t)), liquidations: [], loads: bedFrom(0) };
    const m1 = { roundId: w.rid, entryId: eid, tick: 60, stateHash: Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))),
      inputChainHash: batchId(b1), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
    const batch = signedBatchOf(b1, (id) => ed25519.sign(id, session)), mark = joinSigned(encodeCheckpoint(m1), ed25519.sign(checkpointId(m1), session));

    // THE CLIENT'S OWN POSTS, to the seats it names
    for (const i of entryAt) {
      const base = `http://127.0.0.1:${w.signerNodes[i].port}`;
      for (const [path, body] of [['/handout', encodeHandout(dealt.handout)], ['/entry', encodeEntryContract(entry)],
        [`/lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(fields))], [`/fee-lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(feeFields))]]) {
        const got = await fetch(`${base}${path}`, { method: 'POST', body });
        assert.equal(got.status, 201, `setup: seat ${i} ${path}: ${await got.text()}`);
      }
    }
    // ONE BATCH AND ONE FIRST MARK, TO SEAT 0 ONLY; then nothing more from the player
    const seat0 = w.signerNodes[0], others = w.signerNodes.slice(1);
    const heldAtMark = others.map((d) => (d.round.entry(eid) ? 1 : 0));
    const tookBatch = await say(seat0.port, batch), tookMark = await say(seat0.port, mark);
    assert.ok(typeof tookMark !== 'string', `setup: seat 0 receipted the first mark (batch ${tookBatch}, mark ${String(tookMark).slice(0, 160)})`);
    for (let i = 0; i < 120 && Object.keys(seat0.round.firstMarkOffers(eid)).length < 6; i++) await wait(50);
    const firstOffers = Object.values(seat0.round.firstMarkOffers(eid));
    // the relay's time, and far more than any re-offer clock of a refusal (2.5 s)
    for (let i = 0; i < 100 && !others.every((d) => d.round.entry(eid) && d.round.stakeSeen(eid)); i++) await wait(100);
    await wait(6000);
    const setup = { heldAtMark, firstOffers, offersLater: Object.values(seat0.round.firstMarkOffers(eid)), holdEntry: others.map((d) => (d.round.entry(eid) ? 1 : 0)),
      stakeSeen: others.map((d) => (d.round.stakeSeen(eid) ? 1 : 0)), haveMark: others.map((d) => (d.round.firstMarkHeld(w.rid, eid) ? 1 : 0)) };
    const run = { eid, outpoint };
    const after = await lockAfterClose(w, run);
    // AND 30 s MORE, unless five seats signed: a slow seat is not an undecided one
    const count = () => recordsOf(w, run).signed.filter((s) => s && s.startsWith('FAILED')).length;
    for (let i = 0; i < 60 && count() < NEEDED; i++) await wait(500);
    const at = recordsOf(w, run);
    const settle = [];
    for (const d of w.signerNodes) settle.push(await fetch(`http://127.0.0.1:${d.port}/lock-settlement?round=${toHex(w.rid)}`).then(async (x) => `${x.status} ${(await x.text()).slice(0, 160)}`).catch((x) => x.message));
    return { setup, signed: at.signed, signedFailed: count(), noQuorumWhy: at.noQuorumWhy, refundDoors: after.doors, refunded: after.kept, lockHeld: after.lockHeld, settle };
  } finally { await r.close(); }
}
