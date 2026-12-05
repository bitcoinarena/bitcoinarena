// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-longrun-play-1 (clock angle): from 2026.0.39 a mark more than MARK_LAG_TICKS + the start deadline behind the ROUND clock is
// refused "... behind the round's clock ...: not receipted here" (kanban #3704). That refusal is the player's own doing (he sent his first
// mark late in wall time), exactly as the pre-39 "behind this seat's clock for the run" refusal (#2826) is listed in PLAYER_CAUSED_REFUSAL.
// The new wording is not in that list, so POST /first-mark keeps it as an up seat's refusal (round.putRefusedFirstMark) and
// refusedFirstMark() serves it: verify.js #neverStarted then reads the walk-away as started and #noQuorum counts "this signer node was up,
// refused the player's on-time first mark" - §13C's VOID, the stake back, for a player who simply held his first mark back.
// SAFE: a round-clock lag refusal of a first mark is player-caused and is not kept as a refused first mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { assumeAssigned } from './assignment.js';
import { openStore } from '../src/store.js';
import { Round, MARK_LAG_TICKS, playerCausedRefusal } from '../src/round.js';
import { encodeCheckpoint, checkpointId, NO_PREVIOUS, joinSigned } from '../../arena-protocol/src/checkpoint.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const START = 60500n;
const contract = (v, stake) => ({ protocolVersion: v,
  networkId: b32(0x4e), configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH,
  startTimeMs: START, entryCloseMs: START + 45000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: stake, bondMinSats: 50000n,
  blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
});
const session = ed25519.utils.randomSecretKey();
const sign = (c) => joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), session));
function msAt(t) { let ms = Math.floor((t * 50) / 3); while (Number(ticksForMs(BigInt(ms)).ticks) < t) ms++; return ms; }

test('q90-1: a v39 first mark refused for lagging the round clock is the player\'s doing and is not kept as an up seat\'s refusal', () => {
  let now = 1234;
  const r = new Round(openStore(), () => now, { plugins: HOSTED });
  const stake = 100000n;
  const c = contract(39, stake);
  const rid = r.open(c);
  assumeAssigned(r, rid, c.nodes);
  const eid = r.enter({ roundId: rid, playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7),
    stakeMsat: stake, feeMsat: entryFeeMsat(stake, 1000), donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
    stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) });
  r.entryCloseGraceMs = 15000n;
  // the stake is seen in time (5 s after the start): no late-stake Void
  now = Number(START) + 5000; r.putStakeSeen({ entryId: eid, paidMsat: stake, atMs: now });
  assert.equal(r.entryVoid(eid), null);
  // the player holds his tick-0 first mark back until just past the round-clock bound (tick-wise it is on time: 0 <= 0 + 900)
  const bound = MARK_LAG_TICKS + startDeadlineOf(c);
  now = Number(START) + msAt(bound + 2);
  const m0 = sign({ roundId: rid, entryId: eid, tick: 0, stateHash: b32(1), inputChainHash: GENESIS, previousHash: NO_PREVIOUS });
  let why = null;
  try { r.checkpoint(m0); } catch (e) { why = e.message; }
  assert.ok(why && /behind the round's clock/.test(why), `expected the round-clock lag refusal, got ${why}`);
  // what POST /first-mark does with a refusal that is not FORFEIT / closed (server.js: round.putRefusedFirstMark({ bytes, why: e.message }))
  const kept = r.putRefusedFirstMark({ bytes: m0, why });
  const served = r.refusedFirstMark(eid);
  console.log('  FACTS:', JSON.stringify({ why, playerCaused: playerCausedRefusal(why), kept, served: served ? String(served.why).slice(0, 80) : null }));
  assert.equal(playerCausedRefusal(why), true, 'the round-clock lag refusal is not listed as player-caused (PLAYER_CAUSED_REFUSAL knows only the pre-39 wording)');
  assert.equal(kept, false, 'the seat kept the player\'s own late first mark as an operator-side refusal');
  assert.equal(served, null, 'GET /refused-first-mark serves it, so peers count it toward §13C VOID');
});
