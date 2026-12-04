// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit #1489 r70 play-2 (kanban #4086): POST /objection asks round.copiedRun (§13D, protocol 39, #3612) FIRST - before the bundle is
// read, before the window, before anything a stranger must show. copiedRun builds the canonical transcript (§13C: every batch row
// read, decoded, checked, encoded and hashed) of the named entry AND of every entry that joined before it, on the seat's thread,
// on every request - its cache (copiedRuns) is keyed by the canonical hash, which is only known after the build. So a stranger who
// knows a public (round, entry) pair of a running v39 shared-world round sends a 1-byte POST /objection again and again, and each
// costs the seat one whole-run build per earlier entry (#2743 measured 132 ms for a 10,800-row run). An attacker who joins early
// (free round) with one-tick batches makes every such request dearer.
// Safe: junk objections asked again for unchanged runs do not rebuild those runs' canonical transcripts each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { opts } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { HOSTED } from './plugins/hosted.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_SHARED_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS, decodeTranscript, flatten } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { COPIED_RUN_VERSION } from '../../arena-protocol/src/constants.js';
import { COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';

// the other committee members, whose receipts this seat carries (§10 gossip) - the run is canonical at 5 of 7 (§13C)
const peers = Array.from({ length: 6 }, () => schnorr.utils.randomSecretKey());
const receiptFrom = (secret, id) => { const r = { checkpointId: id, nodePubkey: schnorr.getPublicKey(secret), receivedAtMs: BigInt(testNow()) };
  return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)); };

const b32 = (n) => new Uint8Array(32).fill(n);
function msAt(t) { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; }

test('wf1489-r70-play-2: a stranger\'s 1-byte POST /objection rebuilds the canonical transcript of every earlier entry, every time', { timeout: 300000 }, async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const START = BigInt(Math.ceil(testNow() / 1000) * 1000 + 20000);
    const c = { protocolVersion: COPIED_RUN_VERSION,
      networkId: b32(0x4e), configHash: TRUCK_SHARED_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
      startTimeMs: START, entryCloseMs: START + 45000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
      federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
      censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
      blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
      rankNumerator: 3, rankDenominator: 4, nodes: [a.round.pubkey, ...peers.map((k) => schnorr.getPublicKey(k))] };
    const r = a.round;
    const rid = r.open(c);
    assumeAssigned(r, rid, c.nodes);
    const entryOf = (n, key, joinTick) => ({ roundId: rid, playerPubkey: b32(0x40 + n), sessionPubkey: ed25519.getPublicKey(key), stakeCommitment: b32(0x60 + n),
      stakeMsat: 0n, feeMsat: entryFeeMsat(0n, 1000), donationMsat: 0n, joinTick, worldSecret: new Uint8Array(32), vssSharesRef: new Uint8Array(32),
      stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32), copiedRunRule: COPIED_RUN_RULE_HASH });
    const sign = (key, m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
    const carried = (m) => { for (const k of peers.slice(0, 4)) r.takeReceipt(receiptFrom(k, checkpointId(m))); };
    const at = (t) => skipTo(Number(START) + msAt(t));
    // two early entries (the attacker's, one-tick batches) and the entry the objections name, which joined after them
    const RUN = 5400;
    const players = [{ n: 1, join: 0 }, { n: 2, join: 1 }, { n: 3, join: 100 }].map((p) => ({ ...p, key: ed25519.utils.randomSecretKey() }));
    for (const p of players) { p.e = entryOf(p.n, p.key, p.join); r.enter(p.e); p.eid = entryId(p.e); }
    at(1);
    for (const p of players.slice(0, 2)) { p.m0 = { roundId: rid, entryId: p.eid, tick: p.join, stateHash: b32(0x01), inputChainHash: GENESIS, previousHash: NO_PREVIOUS }; r.checkpoint(sign(p.key, p.m0)); carried(p.m0); }
    at(101);
    { const p = players[2]; p.m0 = { roundId: rid, entryId: p.eid, tick: p.join, stateHash: b32(0x01), inputChainHash: GENESIS, previousHash: NO_PREVIOUS }; r.checkpoint(sign(p.key, p.m0)); carried(p.m0); }
    at(RUN + 110);
    for (const p of players) {
      let prev = GENESIS;
      const len = RUN;
      if (p.n === 3) for (let t = 0; t < len; t += 600) { const bt = { roundId: rid, entryId: p.eid, previousHash: prev, firstTick: p.join + t, ticks: Array.from({ length: 600 }, (_, i) => [65536, (t + i) % 7, 0, 0, 0]), liquidations: [], loads: [] }; r.batch(encodeInputBatch(bt)); prev = batchId(bt); }
      else for (let t = 0; t < len; t++) { const bt = { roundId: rid, entryId: p.eid, previousHash: prev, firstTick: p.join + t, ticks: [[65536, (t * 13 + p.n) % 9000, 0, 0, 0]], liquidations: [], loads: [] }; r.batch(encodeInputBatch(bt)); prev = batchId(bt); }
      const m1 = { roundId: rid, entryId: p.eid, tick: p.join + len, stateHash: b32(0x02), inputChainHash: prev, previousHash: checkpointId(p.m0) };
      r.checkpoint(sign(p.key, m1)); carried(m1);
    }
    // count the whole-run builds: canonicalTranscript's one read of every batch row of an entry
    const db = r.db; const prep = db.prepare.bind(db); let builds = 0;
    db.prepare = (sql) => { if (/^SELECT bytes FROM batches WHERE round_id = \? AND entry_id = \? ORDER BY seq$/.test(sql)) builds++; return prep(sql); };
    const base = `http://127.0.0.1:${a.port}`;
    const target = players[2].eid;
    const ASKS = 10;
    const statuses = []; let ms = 0;
    for (let i = 0; i < ASKS; i++) {
      const t0 = Date.now();
      const res = await fetch(`${base}/objection?round=${toHex(rid)}&entry=${toHex(target)}`, { method: 'POST', body: new Uint8Array([i]) });
      await res.text(); ms += Date.now() - t0; statuses.push(res.status);
    }
    console.log(`  FACTS: ${ASKS} one-byte POST /objection by a stranger (answers ${[...new Set(statuses)].join(',')}): ${builds} whole-run canonical builds of the round's entries, ${ms} ms of the seat in all`);
    assert.ok(builds <= players.length, `${ASKS} junk objections made the seat rebuild ${builds} canonical transcripts of unchanged runs (${ms} ms) - one per earlier entry per request`);
  } finally { await a.close(); }
});
