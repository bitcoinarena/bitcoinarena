// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4750, from audit wf20-c1-pat-entry-2 (gap in #4136, pattern P1/P11-like: a self-declared marker decides): round.js stakeLockHolding (#4136) lets the refused-round
// return door (POST /refused-lock) and the forfeit (forfeit.js message) treat a VERIFIED stake lock of an entry of another round as holding
// nothing when that entry "carries no lock claim" (#1897) - meant for a stranger's lockless copy. But the lock claim is the player's own optional
// POST /lock-claim: a player who simply never sends it is staked all the same (POST /lock verifies and counts the lock without it). Staked in a
// live round LIVE, he deals a handout of an OLDER round of the same committee (entries closed long ago) with his own stake point, and hands his
// very LIVE stake lock to every seat's OLD return door: each seat keeps it, and GET /forfeit of OLD signs its contract id - a Cancel of the
// stake he plays (and may lose) in LIVE, while every seat still counts it there.
// Safe behaviour: a lock that stakes an entry this seat verified and counts (its stake lock row, seen) is never kept nor forfeited as another
// round's refused lock, whether or not that entry posted a lock claim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyPair, returnSig, askBack, keptId, handBack } from './refused-lock-fixture.js';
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
async function enterStaked(w, who, preimage, { lockClaim = true, feeLock = true } = {}) {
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
    if (lockClaim) {
      const claimed = await fetch(`${base(d)}/lock-claim?entry=${toHex(eid)}`, { method: 'POST', body: schnorr.sign(lockClaimDigest(eid), preimage) });
      assert.equal(claimed.status, 201, await claimed.text());
    }
    const locked = await fetch(`${base(d)}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
    assert.equal(locked.status, 201, await locked.text());
    if (!feeLock) continue;
    const fee = await fetch(`${base(d)}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) });
    assert.equal(fee.status, 201, await fee.text());
  }
  return { eid, entry, fields, outpoint, feeFields };
}

test('audit-4750 (wf20-c1-pat-entry-2): a staked entry that sent no lock claim does not get its live stake lock returned through another round\'s refused-lock door', { timeout: 240000 }, async () => {
  const w = await lockRound({});
  try {
    const old = await openLockRound(w, { endMs: testNow() + 3000 - 400000 });
    assert.equal(toHex(old.claimPk), toHex(w.claimPk), 'the two rounds of one committee share the claim key');
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const P = secretScalar();
    const who = { name: 'cheat', ...keyPair(), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
    // staked in LIVE at both seats - with no POST /lock-claim
    const live = await enterStaked(w, who, P, { lockClaim: false });
    const counted = w.nodes.map((d) => !!d.round.stakeLock(live.eid) && !!d.round.stakeSeen(live.eid));
    assert.deepEqual(counted, [true, true], 'the live stake is verified and counted at every seat without a lock claim');
    const X = String(w.a.round.stakeLock(live.eid).contractId);
    // a handout of OLD with his own stake secret, at both seats
    const dealtOld = await deal(w, old.rid, P, who.key);
    assert.equal(dealtOld.ok, true, dealtOld.why);
    const hOld = [];
    for (const d of w.nodes) { const r = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealtOld.handout) }); hOld.push(r.status); }
    // ...and his LIVE stake lock (same outpoint, same fields) handed to every seat's OLD return door
    const op = `${toHex(live.outpoint.txid)}:${live.outpoint.outIdx}`;
    const kept = [];
    for (const d of w.nodes) {
      const r = await fetch(`${base(d)}/refused-lock?round=${toHex(old.rid)}`, { method: 'POST', body: JSON.stringify({ outpoint: op, fields: lockFieldsToJson(live.fields) }) });
      kept.push([r.status, (await r.text()).slice(0, 200)]);
    }
    const named = kept.map(([, said]) => (said.match(/entry=([0-9a-f]{64})/) || [])[1]).find(Boolean) || null;
    let forfeit = null;
    if (named) {
      const f = await fetch(`${base(w.a)}/forfeit?round=${toHex(old.rid)}&entry=${named}&sig=${returnSig(old, named, live, who.secret)}`);
      forfeit = f.status === 200 ? { status: 200, ...(await f.json()) } : { status: f.status, why: (await f.text()).slice(0, 200) };
    }
    const cancelsLive = !!(forfeit && forfeit.signature) && forfeit.contractId === X
      && schnorr.verify(fromHex(forfeit.signature), fromHex(X), live.fields.claimPk.subarray(1));
    const facts = { handoutOld: hOld, kept, liveContractId: X, liveStillCounted: w.nodes.map((d) => !!d.round.stakeSeen(live.eid)),
      forfeit: forfeit && { status: forfeit.status, contractIdIsLive: forfeit.contractId === X, why: forfeit.why }, cancelsLive };
    console.log('  FACTS wf20-c1-pat-entry-2:', JSON.stringify(facts));
    // the door keeps it, the note decides nothing (kanban #7819): the signing refuses, also on the player's own signature
    assert.deepEqual(kept.map(([s]) => s), [201, 201], kept.join('\n'));
    assert.equal(forfeit.status, 409, forfeit.why); assert.match(forfeit.why, /that lock stakes an entry/);
    assert.equal(cancelsLive, false, 'the committee signed, through OLD\'s return door, the forfeit of a stake lock still counted in the live round');
  } finally { await w.close(); }
});

// the same door with the stake lock still waiting for its fee lock, which counts it: whichever comes first, that or the return the player signs for, shuts the other out
test('audit-4750: a waiting stake lock kept as another round\'s refused lock is never both counted by its fee lock and signed back', { timeout: 240000 }, async () => {
  const w = await lockRound({});
  try {
    const old = await openLockRound(w, { endMs: testNow() + 3000 - 400000 });
    skipTo(Number(w.c.committeeTimeMs) + 20);
    for (const first of ['the fee lock', 'the return']) {
      const P = secretScalar(), who = { name: first, ...keyPair(), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
      const live = await enterStaked(w, who, P, { lockClaim: false, feeLock: false }), seen = () => w.nodes.map((d) => !!d.round.stakeSeen(live.eid));
      assert.deepEqual(w.nodes.map((d) => !!d.round.stakeLock(live.eid) && !d.round.stakeSeen(live.eid)), [true, true], 'verified, waiting for its fee lock');
      const dealtOld = await deal(w, old.rid, P, who.key);
      assert.equal(dealtOld.ok, true, dealtOld.why);
      for (const d of w.nodes) await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealtOld.handout) });
      const kept = [];
      for (const d of w.nodes) kept.push(await handBack(d, old, live.outpoint, live.fields));
      const id = keptId(kept[0]);
      assert.equal((await askBack(w.a, old, id))[0], 403, 'a stranger\'s ask is answered');
      const fees = () => Promise.all(w.nodes.map(async (d) => (await fetch(`${base(d)}/fee-lock?entry=${toHex(live.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(live.feeFields)) })).text()));
      const back = () => askBack(w.a, old, id, returnSig(old, id, live, who.secret));
      if (first === 'the fee lock') {
        const said = await fees(); assert.deepEqual(seen(), [true, true], said.join('\n'));
        const [status, why] = await back(); assert.equal(status, 409, why); assert.match(why, /that lock stakes an entry/);
      } else {
        const [status, why] = await back(); assert.equal(status, 200, why);
        const said = await fees(); assert.deepEqual(seen(), [false, false], `a stake signed back is counted by its fee lock: ${said.join('\n')}`);
      }
    }
  } finally { await w.close(); }
});
