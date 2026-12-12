// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4584 (audit wf20 c0-longrun-entry-1, gap in #4310): A DAY ROUND'S DOOR STILL DECODES EVERY ENTRY OF THE ROUND FOR EACH NEW ENTRY.
// #4310 made enter()'s session-key check read only the entries of one player key (round.entriesOfKey), because a stranger's
// thousands of free entries made every later POST /entry slower. The day round's door (kanban #3990, round.js enter: the attempt
// and one-run-at-a-time rules) still reads this.entriesOf(round) - every entry of the round decoded - and filters it by player.
// A day round is free and lives a whole UTC day: a stranger with fresh player keys posts attempt 0 entries all day, and the
// cost of every later entry (the honest player's own) grows with the day's entries; the same read happens on every relayed copy.
// SAFE: free entries a stranger posts into a day round do not grow the cost of a later entry's door check without bound
// (the door reads the player's own entries, not the whole round).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { COPIED_RUN_RULE_HASH_40 as COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { manifestBodyId, gameIdOf, encodeManifestBody, ORIENTATION, LIVE_COUNT, DUTY_KIND, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { roundEndMs, startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { OPR_NAME, OPR_TITLE, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS, OPR_ATTEMPTS, OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';

// Orange Pill Run's day manifest as tools/manifest-v40.mjs oprBody builds it (that tool needs Next Block placed; its fields copied here),
// under a test developer key and a stand-in client hash
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const body = { gameName: OPR_NAME, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(OPR_CORE_HASH), configs: [fromHex(OPR_CONFIG_HASH)] }], runTicksMax: OPR_RUN_TICKS, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0, clients: [new Uint8Array(32).fill(0xc1)], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: OPR_TITLE, icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: OPR_RUN_TICKS, attempts: OPR_ATTEMPTS, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(OPR_CONFIG_HASH)], seatsPerTable: 0 }, requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: PUB, devKeySet: undefined };
encodeManifestBody(body);
const OPR_TEST_MANIFEST = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
function dayContract({ startMs = 1796083200000n, dayMs = DAY_ROUND_MS, manifest = OPR_TEST_MANIFEST } = {}) {
  const bb = (n) => new Uint8Array(32).fill(n);
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: bb(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: bb(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: bb(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [bb(4)] };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  void roundEndMs;
  return c;
}

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

// kanban #4601: a day round's entry proof - the session key's signature, then the round key's
const dayProof = (e, session, sk) => { const id = entryId(e), o = new Uint8Array(128);
  o.set(ed25519.sign(entryProofDigest(id), session), 0); o.set(schnorr.sign(dayEntryPlayerDigest(id), sk), 64); return o; };
function freeEntry(r, rid, joinTick) {
  const session = ed25519.utils.randomSecretKey();
  const sk = schnorr.utils.randomSecretKey();   // kanban #4601: a round key that signs its entry
  const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(sk), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick, attempt: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH };
  return { e, proof: dayProof(e, session, sk) };
}

test('audit-4584: a day round\'s free entries do not make each later entry decode the whole round', { timeout: 600000 }, () => {
  const clock = { now: Number(DAY0 + 700000n) };
  const r = new Round(openStore(), () => clock.now, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  const c = dayContract();
  const rid = r.open(c);
  r.dayGate = () => ({ ok: true });
  assert.ok(r.dayOf(c), 'a day round');
  const j = ticksGone(DAY0, BigInt(clock.now));
  // count the whole-round reads the door makes (a wrapper on this instance only; the source is untouched)
  const whole = r.entriesOf.bind(r);
  let wholeReads = 0, rowsDecoded = 0;
  r.entriesOf = (id) => { wholeReads++; const rows = whole(id); rowsDecoded += rows.length; return rows; };
  const probe = () => {
    const xs = [];
    for (let i = 0; i < 15; i++) { const { e, proof } = freeEntry(r, rid, j); const t0 = process.hrtime.bigint(); r.enter(e, { proof }); xs.push(Number(process.hrtime.bigint() - t0) / 1e6); }
    return median(xs);
  };
  const before = probe();
  const N = Number(process.env.WF20_N || 2000);
  for (let i = 0; i < N; i++) { const { e, proof } = freeEntry(r, rid, j); r.enter(e, { proof }); }
  wholeReads = 0; rowsDecoded = 0;
  const after = probe();
  const stored = whole(rid).length;
  console.log('  FACTS (audit-4584):', JSON.stringify({ N, stored, enterMsBefore: before.toFixed(2), enterMsAfter: after.toFixed(2), wholeRoundReadsIn15Entries: wholeReads, rowsDecodedIn15Entries: rowsDecoded }));
  assert.ok(stored >= N, 'the stranger\'s free day-round entries were taken');
  assert.ok(rowsDecoded < 15 * 100,
    `15 new entries into a day round holding ${stored} free stranger entries decoded ${rowsDecoded} entry rows (${wholeReads} whole-round reads): the day door reads entriesOf(round) and filters by player for each entry; one entry now takes ${after.toFixed(2)} ms (${before.toFixed(2)} ms before)`);
});
