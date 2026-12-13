// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4744: regression test (from audit #4535 c1-longrun-play-1).
// wf20 c1-longrun-play 1 (long-running state): the hourly transcript prune (transcript-prune.js pruneTranscripts) deletes a round's
// `ticks`, `batches` and `checkpoints` once its claim window ends - but Round.batch() writes every event a /play batch carries into four
// more per-tick tables (`tapes`, `samples`, `liquidations`, `loads`), and nothing ever deletes those rows. Every run a seat ever took
// (honest ones too: the client sends its tape at tick 0) leaves them for good, and any stranger with a free entry can put up to the
// run's byte bound of tape/sample/liquidation rows into every seat's database, which then outlive the transcript they came from: days of
// uptime only grow the disk. Worse, Round.transcript() still answers those orphan events for a run whose ticks were pruned.
// SAFE: once a round's transcript is pruned, none of its per-tick event rows stay behind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { COUNTER, CONFIGS, COUNTER_GAME, COUNTER_GAME_ID } from './cores/counter.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { encodeInputBatch } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { pruneTranscripts } from '../src/transcript-prune.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contract = () => ({
  networkId: NETWORK_ID_REGTEST, configHash: CONFIGS[0].hash, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: CONFIGS[0].config.ticks,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
});
const entryFor = (rid, n) => ({
  roundId: rid, playerPubkey: b32(5), sessionPubkey: b32(n),
  stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: entryFeeMsat(0n), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
});

test('the claim-window prune leaves no per-tick event rows (tapes, samples, liquidations, loads) of the pruned run behind', () => {
  const db = openStore(':memory:');
  const r = new Round(db, () => 1234, { plugins: [COUNTER_GAME] });
  const rid = r.open(contract());
  const eid = r.enter(entryFor(rid, 6));
  // a free run's batches: each tick carries a sample and a zero-size liquidation, each batch one 64-price tape (all taken unattested in a free round)
  let total = 0;
  for (let first = 0; first < 40; first += 10) {
    const ticks = Array.from({ length: 10 }, () => [65536, 0, 0, 0, 0]);
    const at = Array.from({ length: 10 }, (_, i) => first + i);
    total += r.batch(encodeInputBatch({ roundId: rid, entryId: eid, previousHash: r.head(rid, eid), firstTick: first, ticks,
      liquidations: at.map((t) => [t, 0]), samples: at.map((t) => [t, 100 + t]), tapes: [[first, ...Array.from({ length: 64 }, (_, i) => 1000 + i)]] }));
  }
  assert.equal(total, 40);
  r.close(rid);
  const n = (t) => db.prepare(`SELECT COUNT(*) c FROM ${t} WHERE round_id = ?`).get(Buffer.from(rid)).c;
  const before = { ticks: n('ticks'), batches: n('batches'), tapes: n('tapes'), samples: n('samples'), liquidations: n('liquidations') };

  // DAYS LATER: the round's claim window has ended (keptUntil 0), the hourly prune runs
  const p = pruneTranscripts({ db, nowMs: Date.now(), keptUntil: () => 0 });
  const after = { ticks: n('ticks'), batches: n('batches'), tapes: n('tapes'), samples: n('samples'), liquidations: n('liquidations'), loads: n('loads') };
  let served = null;
  try { const t = r.transcript(rid, eid); served = { ticks: t.ticks.length, tapes: (t.tapes || []).length, samples: (t.samples || []).length, liquidations: (t.liquidations || []).length }; } catch (e) { served = e.message; }
  console.log('  FACTS:', JSON.stringify({ pruned: p.pruned.length, before, after, servedAfterPrune: served }));
  assert.equal(p.pruned.length, 1, 'the round was pruned');
  assert.equal(after.ticks + after.batches, 0, 'its ticks and batches went');
  assert.deepEqual({ tapes: after.tapes, samples: after.samples, liquidations: after.liquidations, loads: after.loads },
    { tapes: 0, samples: 0, liquidations: 0, loads: 0 },
    `the run's per-tick event rows outlive its pruned transcript for good: ${JSON.stringify(after)}`);
});
