// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4710 (audit wf20 c0-outsider-play #2, gap in #4117): POST /objection asks round.copiedRun (§13D) FIRST, before the bundle is read. #4117 keeps
// each entry's run in `copiedRunOf`, a Map of at most 256 keys that drops its OLDEST key on a miss and never moves a hit to the back
// (FIFO, not LRU). copiedRun walks the round's entries in the same order on every ask, so once a shared-world round holds more than
// 256 other entries every lookup misses: the key it needs next is always the one the previous miss just pushed out. Every stranger's
// 1-byte POST /objection then rebuilds the canonical transcript (§13C: every batch row read, decoded, checked, encoded, hashed) of
// EVERY other entry - as before #4117 - and so does the close / re-run / settlement for each entry (N^2 builds). Free entries (stake 0)
// cost the attacker nothing but keys.
// Safe: junk objections asked again for unchanged runs do not rebuild those runs' canonical transcripts each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { assumeAssigned } from './assignment.js';
import { testNow, skipTo } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { COUNTER, COUNTER_HASH } from './cores/counter.js';
import { testGame } from './plugins/sign.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { COPIED_RUN_VERSION } from '../../arena-protocol/src/constants.js';
import { COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';

// packages/nextblock is not in this tree: a replayed game of its own with ONE SHARED-WORLD config (a config's `worldShared`, plugins.js)
const RUN_TICKS = 1200;
const SHARED = { target: 1000, ticks: RUN_TICKS, worldShared: true };
const SHARED_HASH = createHash('sha256').update(`counter-config:shared:${SHARED.target}:${SHARED.ticks}`).digest();
const GAME = testGame({ name: 'shared-counter', cores: new Map([[COUNTER_HASH, Object.freeze({ ...COUNTER, configs: new Map([[SHARED_HASH.toString('hex'), SHARED]]) })]]), runTicksMax: RUN_TICKS });

const b32 = (n) => new Uint8Array(32).fill(n);
const BEACON = { hash: b32(0x9b), height: 900001, timeMs: 900n };
const beaconFor = (q) => ({ ...BEACON, timeMs: q && q.contract && typeof q.contract.committeeTimeMs === 'bigint' ? q.contract.committeeTimeMs + 400n : BEACON.timeMs });
const opts = { funded: () => true, randomnessFor: beaconFor, windowChain: CLOCK.chainView(), roundClock: testNow };

// the other committee members, whose receipts this seat carries (§10 gossip) - the run is canonical at 5 of 7 (§13C)
const peers = Array.from({ length: 6 }, () => schnorr.utils.randomSecretKey());
const receiptFrom = (secret, id) => { const r = { checkpointId: id, nodePubkey: schnorr.getPublicKey(secret), receivedAtMs: BigInt(testNow()) };
  return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), secret)); };
function msAt(t) { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; }

const OTHERS = Number(process.env.C0_ENTRIES || 300);   // > 256, the size of copiedRunOf
const LEN = 40;                                          // each run: 40 one-tick batches

test('kanban #4710 (wf20 c0-outsider-play #2) (gap in #4117): with more than 256 entries in a shared-world round, every stranger\'s 1-byte POST /objection rebuilds every other run', { timeout: 300000 }, async (t) => {
  // THE CLOCK STANDS, AND MOVES ONLY WHERE THE TEST SKIPS IT (kanban #7568). A guess at the CI red, not reproduced: the round's clock ran
  // on while 301 runs were set up, and past 1,500 ticks (25 s) a mark is refused as behind it
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = await serve(openStore(':memory:'), { plugins: [GAME], port: 0, ...opts });
  try {
    const START = BigInt(Math.ceil(testNow() / 1000) * 1000 + 20000);
    const c = { protocolVersion: COPIED_RUN_VERSION,
      networkId: b32(0x4e), configHash: new Uint8Array(SHARED_HASH), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: GAME.gameId, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'),
      startTimeMs: START, entryCloseMs: START + 45000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
      federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
      censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
      blockTicks: RUN_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
      rankNumerator: 3, rankDenominator: 4, nodes: [a.round.pubkey, ...peers.map((k) => schnorr.getPublicKey(k))] };
    const r = a.round;
    const rid = r.open(c);
    assumeAssigned(r, rid, c.nodes);
    const entryOf = (n, key, joinTick) => ({ roundId: rid, playerPubkey: (() => { const p = new Uint8Array(32); new DataView(p.buffer).setUint32(0, n + 1); p[31] = 0x40; return p; })(),
      sessionPubkey: ed25519.getPublicKey(key), stakeCommitment: b32(0x60),
      stakeMsat: 0n, feeMsat: entryFeeMsat(0n, 1000), donationMsat: 0n, joinTick, worldSecret: new Uint8Array(32), vssSharesRef: new Uint8Array(32),
      stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32), copiedRunRule: COPIED_RUN_RULE_HASH });
    const sign = (key, m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), key));
    const carried = (m) => { for (const k of peers.slice(0, 4)) r.takeReceipt(receiptFrom(k, checkpointId(m))); };
    const at = (t) => skipTo(Number(START) + msAt(t));
    // OTHERS free entries joined at tick 0 (the attacker's, one key each), and the entry the objections name, which joined after them
    const players = [...Array.from({ length: OTHERS }, (_, i) => ({ n: i, join: 0 })), { n: OTHERS, join: 100 }].map((p) => ({ ...p, key: ed25519.utils.randomSecretKey() }));
    for (const p of players) { p.e = entryOf(p.n, p.key, p.join); r.enter(p.e); p.eid = entryId(p.e); }
    at(1);
    for (const p of players.slice(0, OTHERS)) { p.m0 = { roundId: rid, entryId: p.eid, tick: p.join, stateHash: b32(0x01), inputChainHash: GENESIS, previousHash: NO_PREVIOUS }; r.checkpoint(sign(p.key, p.m0)); carried(p.m0); }
    at(101);
    { const p = players[OTHERS]; p.m0 = { roundId: rid, entryId: p.eid, tick: p.join, stateHash: b32(0x01), inputChainHash: GENESIS, previousHash: NO_PREVIOUS }; r.checkpoint(sign(p.key, p.m0)); carried(p.m0); }
    at(LEN + 110);
    for (const p of players) {
      let prev = GENESIS;
      for (let t = 0; t < LEN; t++) { const bt = { roundId: rid, entryId: p.eid, previousHash: prev, firstTick: p.join + t, ticks: [[65536, (t * 13 + p.n) % 9000, 0, 0, 0]], liquidations: [], loads: [] }; r.batch(encodeInputBatch(bt)); prev = batchId(bt); }
      const m1 = { roundId: rid, entryId: p.eid, tick: p.join + LEN, stateHash: b32(0x02), inputChainHash: prev, previousHash: checkpointId(p.m0) };
      r.checkpoint(sign(p.key, m1)); carried(m1);
    }
    // count the whole-run builds: canonicalTranscript's one read of every batch row of an entry
    const db = r.db; const prep = db.prepare.bind(db); let builds = 0;
    db.prepare = (sql) => { if (/^SELECT bytes FROM batches WHERE round_id = \? AND entry_id = \? ORDER BY seq$/.test(sql)) builds++; return prep(sql); };
    const base = `http://127.0.0.1:${a.port}`;
    const target = players[OTHERS].eid;
    const ASKS = 5;
    const statuses = []; const each = [];
    for (let i = 0; i < ASKS; i++) {
      const before = builds;
      const t0 = performance.now();
      const res = await fetch(`${base}/objection?round=${toHex(rid)}&entry=${toHex(target)}`, { method: 'POST', body: new Uint8Array([i]) });
      await res.text(); statuses.push(res.status); each.push({ builds: builds - before, ms: Math.round(performance.now() - t0) });
    }
    console.log(`  FACTS c0-2: ${OTHERS + 1} entries; ${ASKS} one-byte POST /objection by a stranger (answers ${[...new Set(statuses)].join(',')}): per ask ${JSON.stringify(each)}; ${builds} whole-run canonical builds in all`);
    assert.ok(builds <= players.length, `${ASKS} junk objections made the seat rebuild ${builds} canonical transcripts of unchanged runs (${each.map((x) => x.ms).join('+')} ms) - every other entry's run again on every ask once the round holds more than 256 entries`);
  } finally { await a.close(); }
});
