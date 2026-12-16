// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4797 (from wf20 c2-game-play-2, malicious game author): a day game's levelSeed is asked SYNCHRONOUSLY on the seat's own thread (server.js dayLevelFor,
// sandbox .call, reached from plugins.js coreOfGame -> dayLevelOf on every pluginForRound of a day round and from GET /day-board) and its
// answer is revived there with NO size cap (core-sandbox.js ANSWER_MAX_OF lists decide, runTicks, runTicksFits - not levelSeed; the gap
// #4140/#4231 closed for those). A levelSeed that answers ~4 MB of values and no safe-integer seed is asked again every 5 s (the 'none' keep).
// SAFE BEHAVIOUR: a levelSeed answer is bounded before the seat parses it; one GET /day-board does not hold the seat's thread.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { coreTreeHashHex } from '../src/core-hash.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, ORIENTATION, LIVE_COUNT, DUTY_KIND } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';
import { manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { signedBatchOf, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ticksGone, dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;   // 2026-12-01 00:00:00 UTC

// THE AUTHOR'S CORE: loads, answers meta and levelSeed at once (so it is hosted and its level is derived), and spins in start()
const dir = mkdtempSync(join(tmpdir(), 'wf20-c2-evil-pad-'));
writeFileSync(join(dir, 'core.js'), `export const CORE = {
  name: 'evil-day', RUN_TICKS: 10800, INPUT_WORDS: 5,
  // a level seed that is never a safe integer (so the seat asks again 5 s later), padded to just under ANSWER_MAX (4 MiB): ~2 M values
  levelSeed() { return { seed: 'no', pad: new Array(2090000).fill(0) }; },
  eventsOf() { return { before() {}, count: {} }; },
  start() { throw new Error('no run'); },
  step() {}, stateHash() { return '00'.repeat(32); }, result() { return { outcome: 'DELIVERED', score: 1 }; },
};
`);
const CORE_HASH = coreTreeHashHex(dir);
const CONFIG = { version: 'evil-1' };
const CONFIG_HASH = createHash('sha256').update(JSON.stringify(CONFIG)).digest('hex');
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x5e)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
// a third-party developer's own signed manifest with the day shape (Orange Pill Run's duty template), its own core
const body = { gameName: 'evil-day', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(CORE_HASH), configs: [fromHex(CONFIG_HASH)] }], runTicksMax: 10800, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0, clients: [], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: 'Evil Day', icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(CONFIG_HASH)], seatsPerTable: 0 }, requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: PUB, devKeySet: undefined };
const manifest = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
const registration = { name: 'evil-day', manifest, gameId: gameIdOf(manifest), donationSet: OPR_DONATION_SET,
  cores: new Map([[CORE_HASH, { name: 'evil-day', hash: CORE_HASH, url: pathToFileURL(join(dir, 'core.js')).href, root: pathToFileURL(dir + '/').href,
    runTicks: 10800, configs: new Map([[CONFIG_HASH, { ...CONFIG }]]) }]]) };

function dayContract() {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(CONFIG_HASH), simCoreHash: fromHex(CORE_HASH),
    startTimeMs: DAY0, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: DAY0 - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] };
  c.entryCloseMs = dayEntryCloseMs(DAY0, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

test('kanban #4797: a day game\'s levelSeed answer is bounded before the seat parses it: one GET /day-board does not hold the seat\'s thread', { timeout: 400000 }, async () => {
  const seat = await serve(openStore(':memory:'), { port: 0, plugins: [registration] });
  let timer = null;
  try {
    const r = seat.round;
    assert.ok(r.plugins.get(toHex(gameIdOf(manifest))), 'the author\'s day game is hosted (it loads and answers meta in its sandbox)');
    let now = Number(DAY0 + 700000n);
    r.now = () => now;
    // THE DAY'S LEVEL IS HELD (what a stood committee certificate gives; dayLevels.levelHeld's answer shape)
    seat.dayLevels.levelHeld = () => ({ levelHash: 'ab'.repeat(32), dayStartS: Number(DAY0 / 1000n) - 86400, candles: [[Number(DAY0 / 1000n) - 86400, 9100000, 9200000, 9000000, 9150000]] });
    const c = dayContract(), rid = r.open(c);
    r.dayGate = () => ({ ok: true });
    // the author (or anybody) plays one entry and sends one batch: the seat now holds ticks of a run
    const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
    const sk = schnorr.utils.randomSecretKey();   // kanban #4601: a day entry is signed by its round key too
    const join = ticksGone(DAY0, BigInt(now)) + 60;
    const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(sk), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: join,
      worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
      feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
    const proof = new Uint8Array(128); proof.set(ed25519.sign(entryProofDigest(entryId(e)), session), 0); proof.set(schnorr.sign(dayEntryPlayerDigest(entryId(e)), sk), 64);
    r.enter(e, { proof });
    const eid = entryId(e);
    const ref = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: join, ticks: Array.from({ length: 60 }, () => [1, 0, 0, 0, 0]), liquidations: [], loads: [] };
    now = Number(DAY0 + msForTicks(BigInt(join + 60)).ms) + 2000;
    const { body: bb, signature } = splitSignedBatch(signedBatchOf(ref, (m) => ed25519.sign(m, session)));
    r.batch(bb, signature);

    // A STRANGER'S GET /day-board, while the seat's event loop is watched
    let last = Date.now(), held = 0;
    timer = setInterval(() => { const t = Date.now(); held = Math.max(held, t - last); last = t; }, 20);
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${seat.port}/day-board?round=${toHex(rid)}`, { signal: AbortSignal.timeout(300000) });
    const took = Date.now() - t0;
    const board = await res.json().catch(() => null);
    clearInterval(timer); timer = null;
    console.log('  FACTS:', JSON.stringify({ status: res.status, tookMs: took, eventLoopHeldMs: held, level: board && board.level, run: board && board.runs && board.runs[0] }));
    // and again once the 5 s 'no level' keep has passed: every stranger GET 5 s apart costs the seat the same
    await new Promise((ok) => setTimeout(ok, 5200));
    let last2 = Date.now(), held2 = 0;
    timer = setInterval(() => { const t = Date.now(); held2 = Math.max(held2, t - last2); last2 = t; }, 20);
    await (await fetch(`http://127.0.0.1:${seat.port}/day-board?round=${toHex(rid)}`)).text();
    clearInterval(timer); timer = null;
    console.log('  FACTS (second GET 5.2 s later):', JSON.stringify({ eventLoopHeldMs: held2 }));
    assert.ok(held < 200 && held2 < 200, `GET /day-board held the seat's own thread ${held} ms and ${held2} ms: the core's levelSeed answer (4 MB, ~2 M values) was revived there with no cap`);
  } finally {
    if (timer) clearInterval(timer);
    await seat.close();
  }
});
