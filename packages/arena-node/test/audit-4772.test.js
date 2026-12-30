// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit-4772 (gap in #4350, pattern P6 reuse): #4350 made "one contract id, one lock" a rule of POST /lock and POST /fee-lock
// (round.contractIdHeldByAnother over stake_locks and fee_locks), because a forfeit is the claim key's signature over the contract id alone
// and the claim key is the committee's in every round it seats. POST /refused-lock (§23.2 REFUSED return) never asks it, and
// contractIdHeldByAnother never reads the refused locks. A player staked in a live round LIVE makes a SECOND federation lock with the very
// same fields (same stake point, amount, claim key, refund key, expiration - so the same contract id X) at another outpoint, deals a handout
// of an OLDER round of the same committee (entries closed long ago) with the same stake point, and hands that second lock to every seat's
// refused-round door. Each seat keeps it; GET /forfeit of it signs X - which is also a valid Cancel of his LIVE stake lock: he takes back a
// stake he lost (the winner's claim then finds no contract).
// Safe behaviour: the refused-round door refuses a lock whose contract id a stake lock of an entry at this seat already holds, and no
// forfeit of the live lock's contract id is signed through another round's return.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyPair, returnSig } from './refused-lock-fixture.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, openLockRound } from './lock-round-fixture.js';
import { feldmanGroup } from '../src/curve.js';
import { rand, secretScalar, b32, warmPlay, playFor } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';
import { entryPaysReserves, entryFeeBpsForRound, roundSplit } from '../../arena-protocol/src/reserves.js';
import { splitDonation, donationSetPaysKeys } from '../../arena-protocol/src/donation.js';
import { donationContractFields } from '../src/stake-lock-signer-node.js';
import { STAKE_LOCK_HEADER } from '../src/server.js';

const base = (d) => `http://127.0.0.1:${d.port}`;
const deal = (w, rid, preimage, key) => { const e = rand(32); return dealHandout({ preimage, signerNodes: w.c.nodes, roundId: rid, playerPubkey: key,
  ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD),
  needed: w.needed || 2, curve: feldmanGroup }); };

// the fixture's lockAndPlay (noMarks), with the stake secret in the caller's hand - the player knows his own P
async function enterStaked(w, who, preimage) {
  const session = ed25519.utils.randomSecretKey();
  const plug = pluginForRound(w.c, w.a.round.plugins);
  const reserves = plug.ok && entryPaysReserves(w.c, plug.plugin.manifest) ? roundSplit(w.c.stakeMsat) : null;
  const feeBps = plug.ok ? entryFeeBpsForRound(w.c, plug.plugin.manifest) : undefined;
  const feeSecret = rand(32);
  const feeOutpoint = { txid: rand(32), outIdx: 1n };
  const dealt = await deal(w, w.rid, preimage, who.key);
  assert.equal(dealt.ok, true, dealt.why);
  const outpoint = { txid: rand(32), outIdx: 0n };
  await warmPlay(who, w.randomness);
  const play = playFor(who, w.randomness);
  const entry = { roundId: w.rid, playerPubkey: who.key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(preimage), stakeMsat: w.c.stakeMsat,
    feeMsat: reserves ? reserves.nodesMsat : entryFeeMsat(w.c.stakeMsat, feeBps),
    donationMsat: reserves ? reserves.protocolDevsMsat + reserves.gameDevsMsat + reserves.reservesMsat : 0n,
    joinTick: 0, worldSecret: play.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a) };
  const devsMsat = reserves ? reserves.protocolDevsMsat + reserves.gameDevsMsat : 0n;
  const t = w.a.settlements && w.a.settlements.donationTargetFor ? w.a.settlements.donationTargetFor(w.c) : null;
  const target = reserves && t && t.ok ? t.target : null;
  if (devsMsat > 0n && target && donationSetPaysKeys(target)) {
    const split = splitDonation({ donationMsat: devsMsat, recipients: target });
    assert.ok(split.owed, split.why);
    const outs = [];
    for (const sh of split.shares.filter((x) => x.amountMsat > 0n)) {
      const o = { txid: rand(32), outIdx: 0n };
      await w.port.put(o, donationContractFields({ recipientPk: sh.recipientPk, amountMsat: sh.amountMsat }));
      outs.push(o);
    }
    entry.donationOutpoints = outs;
  }
  if (reserves) {
    const ro = { txid: rand(32), outIdx: 2n };
    await w.port.put(ro, donationContractFields({ recipientPk: w.reserveKey, amountMsat: reserves.reservesMsat }));
    entry.reserveOutpoint = ro;
  }
  const eid = entryId(entry);
  const span = w.c.stakeExpiryBlocks > 144 ? w.c.stakeExpiryBlocks : 200;
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span };
  await w.port.put(outpoint, fields);
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span };
  await w.port.put(feeOutpoint, feeFields);
  for (const d of w.nodes) {
    const shown = { headers: { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:${outpoint.outIdx}`, fields: lockFieldsToJson(fields) }) } };
    const handed = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout), ...shown });
    assert.equal(handed.status, 201, await handed.text());
    const joined = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry), headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) } });
    assert.equal(joined.status, 201, await joined.text());
    const claimed = await fetch(`${base(d)}/lock-claim?entry=${toHex(eid)}`, { method: 'POST', body: schnorr.sign(lockClaimDigest(eid), preimage) });
    assert.equal(claimed.status, 201, await claimed.text());
    const locked = await fetch(`${base(d)}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
    assert.equal(locked.status, 201, await locked.text());
    const fee = await fetch(`${base(d)}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) });
    assert.equal(fee.status, 201, await fee.text());
  }
  return { eid, entry, fields, outpoint };
}

test('audit-4772: a second lock with a staked lock\'s contract id, kept by another round\'s refused-lock door, does not go back: no Cancel of the live stake', { timeout: 240000 }, async () => {
  const w = await lockRound({});
  try {
    // OLD: an earlier round of the same two seats (same committee, same claim key), its entries closed long ago, nobody entered it
    const old = await openLockRound(w, { endMs: testNow() + 3000 - 400000 });
    assert.equal(toHex(old.claimPk), toHex(w.claimPk), 'the two rounds of one committee share the claim key');
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // THE PLAYER (attacker) stakes in the live round at both seats
    const P = secretScalar();
    const who = { name: 'cheat', ...keyPair(), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
    const live = await enterStaked(w, who, P);
    for (const d of w.nodes) assert.ok(d.round.stakeLock(live.eid), 'the live stake lock is verified at every seat');
    const X = String(w.a.round.stakeLock(live.eid).contractId);
    // ...a second federation lock with the very same fields: the same contract id X, at another outpoint
    const second = { txid: rand(32), outIdx: 0n };
    await w.port.put(second, live.fields);
    assert.equal(String(await w.port.contractId(live.fields)), X);
    // ...a handout of OLD with the same stake secret (A0 = the live stake point) under his own player key, at both seats
    const dealtOld = await deal(w, old.rid, P, who.key);
    assert.equal(dealtOld.ok, true, dealtOld.why);
    const hOld = [];
    for (const d of w.nodes) { const r = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealtOld.handout) }); hOld.push([r.status, (await r.text()).slice(0, 120)]); }
    // ...and the second lock handed to every seat's refused-round return door of OLD
    const op = `${toHex(second.txid)}:${second.outIdx}`;
    const kept = [];
    for (const d of w.nodes) {
      const r = await fetch(`${base(d)}/refused-lock?round=${toHex(old.rid)}`, { method: 'POST', body: JSON.stringify({ outpoint: op, fields: lockFieldsToJson(live.fields) }) });
      kept.push([r.status, (await r.text()).slice(0, 200)]);
    }
    // the return of the kept lock: GET /forfeit of OLD (the id the door named)
    const named = kept.map(([, said]) => (said.match(/entry=([0-9a-f]{64})/) || [])[1]).find(Boolean) || null;
    let forfeit = null;
    if (named) {
      const f = await fetch(`${base(w.a)}/forfeit?round=${toHex(old.rid)}&entry=${named}&sig=${returnSig(old, named, { outpoint: op, fields: live.fields }, who.secret)}`);
      forfeit = f.status === 200 ? { status: 200, ...(await f.json()) } : { status: f.status, why: (await f.text()).slice(0, 200) };
    }
    // A FORFEIT IS A CANCEL OF EVERY CONTRACT WITH THAT ID: does it verify over the LIVE stake lock's contract id under its claim key?
    const cancelsLive = !!(forfeit && forfeit.signature) && forfeit.contractId === X
      && schnorr.verify(fromHex(forfeit.signature), fromHex(X), live.fields.claimPk.subarray(1));
    const facts = { handoutOld: hOld.map(([s]) => s), kept, liveContractId: X,
      liveStillStaked: w.nodes.map((d) => !!d.round.stakeLock(live.eid)), forfeit: forfeit && { status: forfeit.status, contractIdIsLive: forfeit.contractId === X, why: forfeit.why }, cancelsLive };
    console.log('  FACTS audit-4772:', JSON.stringify(facts));
    // the door keeps it, the note decides nothing (kanban #7819): the signing refuses, also on the player's own signature
    assert.deepEqual(kept.map(([s]) => s), [201, 201], kept.join('\n'));
    assert.equal(forfeit.status, 409, forfeit.why); assert.match(forfeit.why, /contract id stakes an entry/);
    assert.equal(cancelsLive, false, 'the committee signed, through OLD\'s return door, a forfeit over the live stake lock\'s contract id: a Cancel of a stake that is still in play');
  } finally { await w.close(); }
});
