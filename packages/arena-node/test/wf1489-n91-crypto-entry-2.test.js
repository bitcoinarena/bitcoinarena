// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n91-crypto-entry-2: A FORFEIT SIGNATURE IS NOT BOUND TO ITS LOCK - ONE RETURN OPENS ANOTHER ROUND'S LOCK.
// A forfeit (the stake's return) is the round claim key's BIP-340 signature over the lock's CONTRACT ID (forfeit.js: "fedimint lnv2:
// forfeit_message is the id"), and the contract id is a hash of the lock's fields only: payment image (the entry's stake point), amount,
// claim key, refund key (the player's key), expiration. The claim key is the COMMITTEE's DKG key (dkg.signerNodeFor(contract.nodes)), the same
// for every round that committee seats - so a player (modified client) who enters two rounds of one committee with the same player key, the
// same stake point (one reused preimage), the same stake and both locks made at one federation height has TWO locks with ONE contract id. No
// seat refuses that (verifyStakeLock checks one lock per OUTPOINT and one player key per ROUND). He cancels his round-1 pick before its close
// (free), the seats hand him round 1's forfeit - and that signature verifies over his round-2 lock's contract id: a Cancel(sig) of the lock
// his round-2 entry is staked with. He watches round 2's outcome and, if he lost, cancels his lock before the seats claim it: a free option on
// every round; the winners' pool is short and the seats' settlement claim of his lock fails.
// SAFE: no forfeit handed out for one lock verifies as the forfeit of another lock the seats still count (a second lock with the same contract
// id is refused, or the forfeit message binds the lock itself).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, openLockRound } from './lock-round-fixture.js';
import { b32, LOSER, rand, secretScalar, warmPlay, playFor } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { cancelId } from '../../arena-protocol/src/order-book.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { entryGiftsInFee, entryFeeBpsForRound } from '../../arena-protocol/src/reserves.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { STAKE_LOCK_HEADER } from '../src/server.js';
import { MARKET } from './plugins/market/index.js';

const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 1_000_000n;
const ROUND = { gameId: MARKET.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 60000n };
const who = { ...LOSER, name: 'n91x', key: b32(0x77), worldSecret: b32(0) };

const feeBps = (w) => { const f = pluginForRound(w.c, w.nodes[0].round.plugins); if (!f.ok) return undefined;
  return entryGiftsInFee(w.c, f.plugin.manifest) ? entryFeeBpsForRound(w.c, f.plugin.manifest) : entryFeeBpsOf(f.plugin.manifest); };

/** One staked pick into round `w`, with the given stake preimage and session key (the fixture's lockAndPlay, noMarks, with the preimage chosen). */
async function enter(w, preimage, session, pick, { refused = null } = {}) {
  const e = rand(32);
  const feeSecret = rand(32);
  const feeOutpoint = { txid: rand(32), outIdx: 1n };
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key,
    ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD),
    needed: w.needed || 2, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  const outpoint = { txid: rand(32), outIdx: 0n };
  await warmPlay(who, w.randomness);
  const play = playFor(who, w.randomness);
  const entry = { roundId: w.rid, playerPubkey: who.key, sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: sha256(preimage), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, feeBps(w)), donationMsat: 0n,
    joinTick: 0, worldSecret: play.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a), pick };
  const eid = entryId(entry);
  const span = w.c.stakeExpiryBlocks > 144 ? w.c.stakeExpiryBlocks : 200;
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span };
  await w.port.put(outpoint, fields);
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk: w.claimPk,
    refundPk: refundKeyOf(who.key), expiration: w.port.height + span };
  await w.port.put(feeOutpoint, feeFields);
  for (const d of w.nodes) {
    const base = `http://127.0.0.1:${d.port}`;
    const shown = { headers: { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:${outpoint.outIdx}`, fields: lockFieldsToJson(fields) }) } };
    const handed = await fetch(`${base}/handout`, { method: 'POST', body: encodeHandout(dealt.handout), ...shown });
    assert.equal(handed.status, 201, handed.status === 201 ? undefined : await handed.text());
    const joined = await fetch(`${base}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
    assert.equal(joined.status, 201, await joined.text());
    const claimed = await fetch(`${base}/lock-claim?entry=${toHex(eid)}`, { method: 'POST', body: schnorr.sign(lockClaimDigest(eid), preimage) });
    assert.equal(claimed.status, 201, await claimed.text());
    const locked = await fetch(`${base}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
    // kanban #4350: a second lock with an equal contract id may be refused at the door - each seat's answer is kept for the test to read
    if (refused) { refused.push(`${locked.status} ${(await locked.text()).slice(0, 120)}`); continue; }
    assert.equal(locked.status, 201, await locked.text());
    const fee = await fetch(`${base}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) });
    assert.equal(fee.status, 201, await fee.text());
  }
  return { eid, entry, fields, outpoint, session };
}

test('n91-crypto-entry-2: the forfeit handed for one round\'s returned lock is not a forfeit of the same player\'s lock in another round', { timeout: 170000 }, async () => {
  const w = await lockRound({ stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000,
    serveOpts: { plugins: [NEXTBLOCK, MARKET.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 100);
    // ROUND 1: a staked pick, cancelled before its close (free); the seats hand its stake back - a forfeit over round 1's lock
    const preimage = secretScalar();
    const e1 = await enter(w, preimage, ed25519.utils.randomSecretKey(), 0);
    const id1 = w.nodes[0].round.stakeLock(e1.eid).contractId;
    for (const d of w.nodes) {
      const r = await fetch(`http://127.0.0.1:${d.port}/cancel?entry=${toHex(e1.eid)}`, { method: 'POST', body: ed25519.sign(cancelId({ roundId: w.rid, entryId: e1.eid }), e1.session) });
      assert.ok(r.status === 201 || r.status === 200, `${r.status} ${await r.text()}`);
    }
    const fr = await fetch(`http://127.0.0.1:${w.nodes[0].port}/forfeit?round=${toHex(w.rid)}&entry=${toHex(e1.eid)}`);
    const ftext = await fr.text();
    assert.equal(fr.status, 200, ftext);
    const forfeit = JSON.parse(ftext);

    // ROUND 2: a later round of the same committee (the same market template), the same player key, the same stake preimage
    const w2 = await openLockRound(w, { stakeMsat: STAKE, round: ROUND, endMs: testNow() + 900000 });
    skipTo(Number(w2.c.committeeTimeMs) + 100);
    console.log('  same claim key in both rounds:', toHex(w.claimPk) === toHex(w2.claimPk), 'rounds differ:', toHex(w.rid) !== toHex(w2.rid));
    assert.equal(toHex(w.claimPk), toHex(w2.claimPk), 'the committee keys its two rounds apart: premise fails');
    const answers = [];
    const e2 = await enter(w2, preimage, ed25519.utils.randomSecretKey(), 1, { refused: answers });
    console.log('  round 2 lock door:', JSON.stringify(answers));
    // SAFE (kanban #4350): the seats refuse a lock whose contract id another entry's lock holds - round 2's entry is staked with nothing they count
    const counted = w2.nodes.filter((d) => d.round.stakeSeen(e2.eid) || d.round.stakeLock(e2.eid)).length;
    if (!counted) {
      // nothing counted is safe only if every seat refused the lock for this reason: a lock that failed for another one proves nothing
      assert.equal(answers.length, w2.nodes.length);
      for (const a of answers) assert.match(a, /^409 this signer node signed a forfeit of that lock back to its player/);
      return;
    }
    const id2 = w2.nodes.find((d) => d.round.stakeLock(e2.eid)).round.stakeLock(e2.eid).contractId;
    console.log('  verified stake locks:', JSON.stringify({ round1: id1.slice(0, 16), round2: id2.slice(0, 16), sameContractId: id1 === id2 }));
    const opensRound2 = schnorr.verify(fromHex(forfeit.signature), fromHex(id2), w2.claimPk.subarray(1));
    console.log('  round 1 forfeit:', JSON.stringify({ contractId: String(forfeit.contractId).slice(0, 16), verifiesAsRound2LocksForfeit: opensRound2 }));
    // SAFE: the return of round 1's lock is no Cancel of the round-2 lock the seats still count to claim
    assert.equal(opensRound2, false, `round 1's forfeit (handed for a cancelled pick) verifies under the committee's claim key over round 2's lock contract id ${id2.slice(0, 16)}: the player can cancel his staked round-2 lock whenever he likes (e.g. after he lost)`);
  } finally { await w.close(); }
});
