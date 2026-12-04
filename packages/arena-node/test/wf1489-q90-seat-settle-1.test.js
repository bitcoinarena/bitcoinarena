// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-seat-settle-1: ONE COMMITTEE SEAT'S RECEIPTS ON A RUN NOBODY PLAYED HOLD AN OBJECTION AGAINST AN HONEST WINNER.
//
// Attack (role b, one seat of the committee): the seat writes a transcript for SOMEONE ELSE's entry - the honest winner's - with
// input batches of idle words (the truck never moves), a mark over its own replay of them signed by a made-up session key, and
// signs the receipt for that mark with its own node key. Any objector key posts it to the honest seat. checkObjectionBundle
// (batch path) checks only: the chain, that one committee member receipted each mark, and the replay. It never checks the
// marks' session-key signatures, the batches' signatures, or that the batches are the run this seat stored for that entry
// (inputsDifferFromStored runs only on the live path), so the forged run "contradicts" the signed DELIVERED result.
// The objection holds and the honest winner's entry goes SUSPENDED; a second such objection after the re-run VOIDs it (13A).
//
// Safe behaviour: a transcript whose batches/marks are not the entry's session-key-signed run (not the inputs this seat stored)
// is refused, whoever receipted it; the honest winner stays PROVISIONALLY_FINAL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { WINNER, LOSER, wait, loaded, RANDOMNESS } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { resultFinality } from '../src/finality.js';
import { buildObjectionBundle } from '../tools/objection-bundle.mjs';
import { decodeTranscript, encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, joinSigned, splitSigned, decodeCheckpoint, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const base = (d) => `http://127.0.0.1:${d.port}`;
const until = async (ok, ms = 30000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (ok()) return true; return ok(); };
const stateAt = (d, w, eid) => resultFinality(d.round, w.rid, eid);
const bytesOfHex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));

test('one seat\'s receipt on an idle run it wrote for the honest winner\'s entry does not hold an objection at an honest seat', async () => {
  const w = await lockRound({ endMs: testNow() + 4000 });
  try {
    const honest = await lockAndPlay(w, WINNER);
    await lockAndPlay(w, LOSER);
    await closeRound(w, { window: false });
    const ok = await until(() => [w.a, w.b].every((d) => stateAt(d, w, honest.eid).state === 'PROVISIONALLY_FINAL'));
    assert.ok(ok, 'the winner was not signed at both seats');
    const signedRun = stateAt(w.a, w, honest.eid).runId;
    const entry = w.a.round.entriesOf(w.rid).find((e) => toHex(e.entryId) === toHex(honest.eid)).entry;

    // THE HONEST CANONICAL TRANSCRIPT, as any seat hands it out: its shape only (batch boundaries, loads, tick count)
    const canon = await (await fetch(`${base(w.a)}/canonical?round=${toHex(w.rid)}&entry=${toHex(honest.eid)}`)).arrayBuffer();
    const t = decodeTranscript(new Uint8Array(canon));
    const lastMark = decodeCheckpoint(splitSigned(t.marks[t.marks.length - 1]).body);

    // THE SEAT'S FORGERY: the same batches with every tick's words idle, chained again, and one mark over its own replay of them
    let prev = t.batches[0].previousHash;
    const batches = t.batches.map((b) => { const x = { ...b, previousHash: prev, ticks: b.ticks.map((r) => r.map(() => 0)) }; prev = batchId(x); return x; });
    const st = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
    const ticks = batches.reduce((n, b) => n + b.ticks.length, 0);
    for (let i = 0; i < ticks; i++) step(st, 0, 0, 0, 0, 0);
    const madeUpSession = ed25519.utils.randomSecretKey();
    const mark = { roundId: w.rid, entryId: honest.eid, tick: lastMark.tick, stateHash: bytesOfHex(stateHash(st)),
      inputChainHash: batchId(batches[batches.length - 1]), previousHash: NO_PREVIOUS, sessionPubkey: ed25519.getPublicKey(madeUpSession) };
    const signedMark = joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), madeUpSession));
    const forged = encodeTranscript({ roundId: t.roundId, entryId: t.entryId, batches, marks: [signedMark] });
    // ONE committee seat (w.b) receipts it with its own node key
    const r = { checkpointId: checkpointId(mark), receivedAtMs: BigInt(Date.now()), nodePubkey: w.b.round.pubkey };
    const receipts = joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), w.b.round.identity.secret));

    const post = async (claimed, { at = w.a, against = signedRun } = {}) => {
      const b = await buildObjectionBundle({ base: base(at), roundId: w.rid, entryId: honest.eid, signedRunId: against,
        playerPubkey: entry.playerPubkey, claimed, transcript: forged, receipts });
      const res = await fetch(`${base(at)}/objection?round=${toHex(w.rid)}&entry=${toHex(honest.eid)}`, { method: 'POST', body: b.bundle });
      return [res.status, (await res.text()).trim()];
    };
    // the claim the forged run replays to: read off the seat's own refusal of a wrong guess
    let got = await post({ outcome: 'FAILED', score: 0 });
    const m = /the replay gives (\S+) (\d+), not the claimed/.exec(got[1]);
    if (m && !(m[1] === 'FAILED' && m[2] === '0')) got = await post({ outcome: m[1], score: Number(m[2]) });
    let after = stateAt(w.a, w, honest.eid);
    console.log(`  FACTS q90-1: forged objection by one seat's receipt -> ${got[0]} ${got[1].slice(0, 200)}; honest winner now ${after.state} (${String(after.why).slice(0, 120)})`);
    // AND THE SECOND ONE (13A): the attacking seat takes the same bundle itself, both seats re-run the honest canonical run and agree,
    // and the same forged run posted against the agreed re-run VOIDs the honest winner's entry at the honest seat
    if (got[0] === 201) {
      const claim = m ? { outcome: m[1], score: Number(m[2]) } : { outcome: 'FAILED', score: 0 };
      const atB = await post(claim, { at: w.b });
      const agreed = await until(() => { const f = stateAt(w.a, w, honest.eid); return !!(f.rerun && f.rerun.runId); }, 60000);
      const rerunRun = stateAt(w.a, w, honest.eid).rerun && stateAt(w.a, w, honest.eid).rerun.runId;
      const second = agreed ? await post(claim, { against: rerunRun }) : [0, 'no re-run agreed'];
      after = stateAt(w.a, w, honest.eid);
      console.log(`  FACTS q90-1: at the attacking seat ${atB[0]}; re-run agreed ${agreed} (${String(rerunRun).slice(0, 16)}, the honest run was ${String(signedRun).slice(0, 16)}); second forged objection -> ${second[0]} ${second[1].slice(0, 120)}; honest winner now ${after.state} (${String(after.why).slice(0, 160)})`);
    }
    assert.equal(got[0], 422, `the honest seat took an objection backed only by one seat's receipt on a run the player never sent: ${got.join(' ')}`);
    assert.equal(after.state, 'PROVISIONALLY_FINAL');
  } finally { await w.close(); }
});
