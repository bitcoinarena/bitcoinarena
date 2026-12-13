// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4794 (wf20 c1-longrun-play 2) (long-running state; gap in #4288): #4288 capped Verifier.carried (CARRIED_MAX) because every run a seat
// closes or retries left one report in memory for the life of the daemon. Its sibling Verifier.seeds - "the committee seed each closed
// round derived, by round id" - is set by every close (onRoundClosed) and every retry of a round with an entry, and is never read, deleted
// or capped anywhere. Days of uptime (a seat closes every round of every series it is drawn for, and the finality watch retries each
// unsigned run) only grow it, so the seat's heap grows until a restart, exactly the #4288 shape on the next field.
// SAFE: what the verifier keeps per closed round in memory is bounded (a cap, or let go with the round), as `carried` is since #4288.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Verifier, CARRIED_MAX } from '../src/verify.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { COUNTER, CONFIGS, COUNTER_GAME_ID } from './cores/counter.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const contract = {
  networkId: NETWORK_ID_REGTEST, configHash: CONFIGS[0].hash, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: COUNTER_GAME_ID, simCoreHash: fromHex(COUNTER.hash), startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash',
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: CONFIGS[0].config.ticks,
  exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes: [b32(4)],
};

test('the verifier\'s per-round committee seeds are bounded over a long uptime (gap in #4288)', async () => {
  const bytes = encodeRoundContract(contract);
  // a seat's store, reduced to what retry() reads: every round has its entry, none signed yet
  const round = {
    pubkey: b32(4),
    db: { arenaPath: '/nonexistent.db' },
    hasResult: () => false,
    get: () => ({ contract: bytes }),
    entriesOf: (rid) => [{ entryId: rid.__eid, entry: {} }],
    objected: () => false,
    now: () => Date.now(),
  };
  const pool = { submit: () => Promise.reject(new Error('the replay pool is not part of this test')) };
  const v = new Verifier(round, { pool, randomnessFor: () => ({ hash: b32(0x9b), height: 900001, timeMs: 900n }) });
  const RUNS = CARRIED_MAX + 2000;
  let started = 0;
  for (let i = 0; i < RUNS; i++) {
    const rid = new Uint8Array(randomBytes(32)); const eid = new Uint8Array(randomBytes(32));
    rid.__eid = eid;
    const work = v.retry(rid, eid);
    if (work) { started++; await work.catch(() => null); }
  }
  const facts = { roundsRetried: RUNS, started, seedsKept: v.seeds.size, carriedCap: CARRIED_MAX };
  console.log('  FACTS:', JSON.stringify(facts));
  assert.equal(started, RUNS, 'every retry reached the replay');
  assert.ok(v.seeds.size <= CARRIED_MAX, `the verifier still holds ${v.seeds.size} committee seeds in memory after ${RUNS} rounds - nothing ever lets one go`);
});
