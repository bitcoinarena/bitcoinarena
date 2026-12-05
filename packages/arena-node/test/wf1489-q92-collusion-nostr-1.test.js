// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92-collusion-nostr-1 (collusion): nostrResultOf (server.js) still takes the PLURALITY of the committee's held results (#1512 only
// added the committee filter, not its fix idea verifiedFinal), and reads the seat's own section 13C decision only when no committee row is held.
// Two colluding committee seats (below the threshold) and a colluding player: the player's run reaches only them, the honest seats decide
// the entry VOID (refund), and every honest seat signs and publishes - once, kept for ever - a kind 30762 event naming the player
// DELIVERED 999999, rank 1. Safe: the signed event says what the seat itself holds FINAL or decided (VOID here), never a sub-threshold word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';

test('wf1489 q92-collusion-nostr-1: two colluding committee seats below the threshold do not set the honest seat\'s signed Nostr result over its own section 13C VOID', async () => {
  const { serve } = await import('../src/server.js');
  const { openStore } = await import('../src/store.js');
  const { Client } = await import('../../arena-client/src/client.js');
  const { HOSTED } = await import('./plugins/hosted.js');
  const { NEXTBLOCK_GAME_ID, TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } = await import('../../nextblock/plugin/nextblock.js');
  const { TEST_FEDERATION_ID } = await import('../../arena-protocol/src/test-federation.js');
  const { BLOCK_TICKS } = await import('../../nextblock/src/rules/gate.js');
  const { TEST_DONATION_SET_REGTEST } = await import('../../arena-protocol/src/test-donation-sets.js');
  const { donationSetId } = await import('../../arena-protocol/src/donation.js');
  const { toHex } = await import('../../arena-protocol/src/hash.js');
  const { encodePlayerResult, joinSignedResult, resultId } = await import('../../arena-protocol/src/result.js');
  const { ed25519 } = await import('@noble/curves/ed25519.js');
  const { createRequire } = await import('node:module');
  const core = createRequire(import.meta.url)('../../nextblock/dist/blwp-core.js');
  const b32 = (n) => new Uint8Array(32).fill(n);
  const session = ed25519.utils.randomSecretKey();
  const node = await serve(openStore(), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const client = new Client({ base: `http://127.0.0.1:${node.port}`, core, sign: (id) => ed25519.sign(id, session), verify: () => true });
    const rid = await client.openRound({
      networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
      censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
      blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
      timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [node.round.pubkey],
    });
    const eid = await client.join({
      roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
    });
    if (!node.round.signerNodes(rid).length) node.round.recordSignerNodes(rid, [node.round.pubkey]);
    assert.deepEqual(node.round.signerNodes(rid).map(toHex), [toHex(node.round.pubkey)], 'the committee is this one node');
    // THE COMMITTEE: this honest seat and two colluding seats (2 of 3 here; 2 of 7 live, below the 5-of-7 threshold)
    const c1 = schnorr.utils.randomSecretKey(), c2 = schnorr.utils.randomSecretKey();
    node.round.recordSignerNodes(rid, [node.round.pubkey, schnorr.getPublicKey(c1), schnorr.getPublicKey(c2)]);
    assert.equal(node.round.signerNodes(rid).length, 3, 'the committee holds the two colluding seats');
    const put = (res, secret) => {
      const body = encodePlayerResult(res);
      const id = resultId(res);
      const sig = schnorr.sign(id, secret);
      node.round.putResult(Buffer.from(rid), Buffer.from(eid), Buffer.from(res.nodePubkey), Buffer.from(id), Buffer.from(joinSignedResult(body, sig)));
    };
    // THE COLLUDING PLAYER sent its transcript to the two colluding seats only: no quorum, and this honest seat decided the entry by
    // section 13C - VOID, the stake refunded. The two colluding seats each sign (with their own committee keys) DELIVERED 999999.
    for (const k of [c1, c2])
      put({ roundId: rid, playerPubkey: b32(5), outcome: 'DELIVERED', score: 999999, transcriptHash: b32(9), simCoreHash: TRUCK_CORE_HASH, nodePubkey: schnorr.getPublicKey(k) }, k);
    node.round.putNoQuorum({ entryId: Buffer.from(eid), roundId: Buffer.from(rid), outcome: 'VOID', why: 'section 13C: no quorum past the result window' });
    assert.equal(node.round.noQuorum(Buffer.from(eid)).outcome, 'VOID', 'this honest seat decided the entry VOID');
    node.round.putLockSettlement({ roundId: rid, txid: 'ab'.repeat(32), message: new Uint8Array(32), signature: new Uint8Array(64), state: 'ACCEPTED', why: 'test' });
    const res = await fetch(`http://127.0.0.1:${node.port}/nostr-results?round=${toHex(rid)}`);
    assert.equal(res.status, 200);
    const e = await res.json();
    assert.equal(e.pubkey, toHex(node.round.pubkey), 'signed by the honest node');
    const c = JSON.parse(e.content);
    assert.equal(c.entries.length, 1);
    assert.equal(c.entries[0].outcome, 'VOID', `the honest seat signed and published outcome ${c.entries[0].outcome} score ${c.entries[0].score} rank ${c.entries[0].rank} for an entry it decided VOID: two colluding seats below the threshold wrote the public result`);
    assert.equal(c.entries[0].rank, null, 'a VOID entry is ranked nowhere');
  } finally { await node.close(); }
});
