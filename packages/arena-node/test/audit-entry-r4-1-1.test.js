// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT entry r4-1 #1: a paying entry that names NO handout (vssSharesRef = 32 zero bytes) is taken at POST /entry, its stake
// lock verified at POST /lock, and it is seated - but no seat holds shares of its stake point P. When it loses (here: walks
// away, FORFEIT 0), the round's settlement must open the loser's P to claim its lock, and cannot: "a loser's P could not be
// opened: that entry published no shares". The whole settlement is refused, the winner is never paid, and the loser's lock
// expires back to him - a free roll that also holds every honest payout of the round.
// SAFE: either the seats refuse such a paying entry (or its lock) at the door, or the round settles with its lock claimed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound } from './lock-round-fixture.js';
import { LOSER, b32, rand, secretScalar, contractFor } from './window-fixture.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract, encodeRoundContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { dealHandout } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { feldmanGroup } from '../src/curve.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { entryGiftsInFee, entryFeeBpsForRound } from '../../arena-protocol/src/reserves.js';
import { verifyStakeLock } from '../src/stake-lock-signer-node.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';

const gameFeeBps = (w) => { const f = pluginForRound(w.c, w.a.round.plugins); if (!f.ok) return undefined;
  return entryGiftsInFee(w.c, f.plugin.manifest) ? entryFeeBpsForRound(w.c, f.plugin.manifest) : entryFeeBpsOf(f.plugin.manifest); };

test('one seat: a stake lock is verified only for an entry whose handout this seat holds; the federation is not asked before', async () => {
  const contract = { ...contractFor([b32(1), b32(2)]), custody: 'FEDERATION' };
  const rid = roundId(contract), who = b32(0x21), point = new Uint8Array(33).fill(2);
  const lockOf = async (vssSharesRef, handouts = []) => {
    const entry = { roundId: rid, playerPubkey: who, sessionPubkey: b32(3), stakeCommitment: b32(4), stakeMsat: contract.stakeMsat, feeMsat: entryFeeMsat(contract.stakeMsat), donationMsat: 0n,
      joinTick: 0, worldSecret: b32(0xc1), vssSharesRef, stakePoint: point, feePreimage: b32(6), stakeLockOutpoint: { txid: b32(7), outIdx: 0n }, feeLockOutpoint: { txid: b32(8), outIdx: 1n },
      claimKeyAttestationRef: b32(0x9a) };
    let asked = 0;
    const port = { status: async () => { asked++; return { blockCount: 1000, stored: null }; }, contractId: async () => 'c' };
    const round = { get: () => ({ contract: encodeRoundContract(contract) }), entry: () => encodeEntryContract(entry), handout: (ref) => (handouts.includes(toHex(ref)) ? {} : null) };
    const fields = { paymentImage: { kind: 'point', bytes: point }, amountMsat: netStakeMsat(entry), claimPk: point, refundPk: refundKeyOf(who), expiration: 1200 };
    const said = await verifyStakeLock({ round, port, entryIdBytes: entryId(entry), fields, claimPk: point });
    return { ...said, asked };
  };
  const none = await lockOf(new Uint8Array(32));
  assert.deepEqual([none.ok, none.asked], [false, 0]);
  assert.match(none.why, /published no shares/);
  const unknown = await lockOf(b32(0x55));
  assert.deepEqual([unknown.ok, unknown.asked], [false, 0]);
  assert.match(unknown.why, /accepted no handout for that entry/);
  const held = await lockOf(b32(0x55), [toHex(b32(0x55))]);
  assert.equal(held.asked, 1, `control: with its handout held the federation is asked: ${held.why}`);
});

test('two seats, over their doors: POST /lock refuses the stake of an entry that names no handout', async () => {
  const w = await lockRound();
  try {
    // THE ATTACKER'S ENTRY: a real stake point P (he knows p), a real stake and fee lock - but no handout posted, no shares named
    const who = { ...LOSER, name: 'noshares', key: b32(0x21) };
    const session = ed25519.utils.randomSecretKey();
    const preimage = secretScalar();
    const e = rand(32);
    const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key,
      ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD),
      needed: w.needed || 2, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const feeSecret = rand(32);
    const outpoint = { txid: rand(32), outIdx: 0n }, feeOutpoint = { txid: rand(32), outIdx: 1n };
    const entry = {
      roundId: w.rid, playerPubkey: who.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: sha256(preimage), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, gameFeeBps(w)), donationMsat: 0n,
      joinTick: 0, worldSecret: b32(0xc1), vssSharesRef: new Uint8Array(32), stakePoint: dealt.handout.commitments[0],
      feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a),
    };
    const eid = entryId(entry);
    const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
      refundPk: refundKeyOf(who.key), expiration: w.port.height + 200 };
    const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, claimPk: w.claimPk,
      refundPk: refundKeyOf(who.key), expiration: w.port.height + 200 };
    await w.port.put(outpoint, fields);
    await w.port.put(feeOutpoint, feeFields);
    const doors = [];
    for (const d of [w.a, w.b]) {
      const base = `http://127.0.0.1:${d.port}`;
      const joined = await fetch(`${base}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
      const j = [joined.status, (await joined.text()).slice(0, 120)];
      const locked = await fetch(`${base}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
      const l = [locked.status, (await locked.text()).slice(0, 120)];
      const fee = await fetch(`${base}/fee-lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) });
      const f = [fee.status, (await fee.text()).slice(0, 120)];
      doors.push({ entry: j, lock: l, fee: f, seen: !!d.round.stakeSeen(eid) });
    }
    console.log('  FACTS (doors):', JSON.stringify(doors));
    for (const x of doors) { assert.match(x.lock[1], /published no shares/); assert.equal(x.seen, false, 'a seat counted a stake it can never open'); }
  } finally { await w.close(); }
});
