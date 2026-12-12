// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4601 (audit wf20 c0-outsider-entry-1): a stranger who reads a day round's public player key (GET /day-board, GET /entry) posts ONE free entry under
// that key with his own session key (his own entry proof), a free attempt index and a join tick at the round's last entry tick. The day
// round door (round.js enter -> dayEntryFits) counts it as the victim's attempt: from then on "one run at a time" refuses every further
// attempt of the victim for the whole day. Safe behaviour: an entry whose player key the poster does not own takes none of that player's
// attempts - the victim's next attempt, after his own first run, is taken. Fixed: a day round's entry proof carries the round key's BIP340
// consent (entry-proof.js dayEntryPlayerDigest) after the session key's signature, at the door and on the relay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest, entryProofFromHeader } from '../../arena-protocol/src/entry-proof.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { COPIED_RUN_RULE_HASH_40 as COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { encodeManifestBody, manifestBodyId, gameIdOf, ORIENTATION, LIVE_COUNT, DUTY_KIND, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { OPR_NAME, OPR_TITLE, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS, OPR_ATTEMPTS, OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';

// Orange Pill Run's first body as tools/manifest-v40.mjs oprBody builds it (that module needs the placed Next Block app, absent in a worktree);
// the hosted client hash is a placeholder - the round door does not read it
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const BODY = { gameName: OPR_NAME, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(OPR_CORE_HASH), configs: [fromHex(OPR_CONFIG_HASH)] }], runTicksMax: OPR_RUN_TICKS, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0, clients: [new Uint8Array(32).fill(0xc1)], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: OPR_TITLE, icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: OPR_RUN_TICKS, attempts: OPR_ATTEMPTS, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(OPR_CONFIG_HASH)], seatsPerTable: 0 }, requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: PUB, devKeySet: undefined };
encodeManifestBody(BODY);
const OPR_TEST_MANIFEST = { ...BODY, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(BODY)), KEY)) };
function dayContract({ startMs = 1796083200000n, dayMs = DAY_ROUND_MS, manifest = OPR_TEST_MANIFEST, ...over } = {}) {
  const b = (n) => new Uint8Array(32).fill(n);
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b(4)], ...over };
  if (!over.entryCloseMs) c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;
const msAt = (tick) => DAY0 + msForTicks(BigInt(tick)).ms;
const why = (f) => { try { f(); return 'taken'; } catch (e) { return e.message; } };
const cat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a, 0); o.set(b, a.length); return o; };

// `roundKey` the secret of the player key the entry names (null: the poster does not hold it); `tailKey` the key the poster signs the tail with
function enter(r, rid, playerKey, over, { roundKey = null, tailKey = roundKey, accepted = false } = {}) {
  const session = ed25519.utils.randomSecretKey();
  const e = { roundId: rid, playerPubkey: playerKey, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH, ...over };
  const id = entryId(e), sess = ed25519.sign(entryProofDigest(id), session);
  r.enter(e, { accepted, proof: tailKey ? cat(sess, schnorr.sign(dayEntryPlayerDigest(id), tailKey)) : sess });
  return e;
}

function setup() {
  const clock = { now: Number(DAY0 + 700000n) };
  const r = new Round(openStore(), () => clock.now, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  const c = dayContract();
  const rid = r.open(c);
  r.dayGate = () => ({ ok: true });
  const d = r.dayOf(c);
  assert.ok(d, 'a day round');
  return { clock, r, rid, d };
}

test('kanban #4601: a stranger\'s free entry under a victim\'s public round key takes none of the victim\'s day attempts', () => {
  const { clock, r, rid, d } = setup();
  const victimSk = schnorr.utils.randomSecretKey(), victim = schnorr.getPublicKey(victimSk);
  const strangerSk = schnorr.utils.randomSecretKey();
  // the victim plays attempt 0 now, his entry proof carrying his round key's consent
  const j = ticksGone(DAY0, BigInt(clock.now));
  assert.equal(why(() => enter(r, rid, victim, { attempt: 0, joinTick: j }, { roundKey: victimSk })), 'taken');
  // the stranger reads the victim's round key from the public board and posts one entry under it at the round's last entry tick: with his own
  // session key's proof alone, with his own key's tail, as a relayed copy - each refused
  const closeTick = ticksGone(DAY0, d.entryCloseMs);
  assert.match(why(() => enter(r, rid, victim, { attempt: 1, joinTick: closeTick })), /round key's consent/, 'no tail');
  assert.match(why(() => enter(r, rid, victim, { attempt: 1, joinTick: closeTick }, { tailKey: strangerSk })), /round key's consent/, 'a stranger\'s tail');
  assert.match(why(() => enter(r, rid, victim, { attempt: 1, joinTick: closeTick }, { tailKey: strangerSk, accepted: true })), /round key's consent/, 'a relayed copy');
  // the victim's first run is over; his page asks for his next attempt (the lowest free index, the tick now)
  clock.now = Number(msAt(j + d.runTicks) + 500n);
  const next = ticksGone(DAY0, BigInt(clock.now));
  const got = why(() => enter(r, rid, victim, { attempt: 1, joinTick: next }, { roundKey: victimSk }));
  assert.equal(got, 'taken', `the victim's second attempt must be taken; refused: ${got}`);
  // the stored proof is the 128-byte one, so the relay hands the consent on
  const held = r.entriesOfKey(rid, victim);
  assert.equal(held.length, 2);
  for (const h of held) assert.equal(r.entryProof(entryId(h.entry)).length, 128);
});

test('kanban #4601: the 128-byte proof travels in the entry proof header; a 64-byte one still parses', () => {
  assert.equal(entryProofFromHeader('ab'.repeat(128)).length, 128);
  assert.equal(entryProofFromHeader('ab'.repeat(64)).length, 64);
  assert.equal(entryProofFromHeader('ab'.repeat(96)), null);
});
