// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4666 (audit wf20 c0-outsider-play #3): GET /day-board (a day round's live board, kanban #3990, server.js dayBoard) is public, is not in DOOR_CACHE
// (and says cache-control: no-store), and on EVERY ask runs readTranscript - every tick row, liquidation, load, sample and tape - of
// EVERY entry of the day round, on the seat's thread, only to learn each run's tick count; every run whose count moved since the last ask
// is then REPLAYED FROM ITS FIRST TICK through the core, on the same thread (dayRuns keeps one replay per tick count). A day round is free
// and takes any number of players, five attempts each, 10,800 ticks a run: a stranger fills it with runs under fresh keys (cheap signed
// batches), moves each by one tick (one 1-tick signed batch each) and asks GET /day-board once - the seat replays every run whole; a bare
// GET of an unchanged board still reads every run.
// Safe: a stranger's GET /day-board does not hold the seat's thread for 100 ms; moved runs are replayed off it, and the board still shows them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { COPIED_RUN_RULE_HASH_40 as COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { oprRegistration, OPR_NAME, OPR_TITLE, OPR_CORE_HASH, OPR_CONFIG_HASH, OPR_RUN_TICKS, OPR_ATTEMPTS, OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';
import { encodeManifestBody, manifestBodyId, ORIENTATION, LIVE_COUNT, DUTY_KIND, RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { clientHash as hostedGameClient } from '../../../tools/hosted-games/client.mjs';

// ORANGE PILL RUN'S DAY ROUND as arena-protocol/test/day-round-3990.test.js builds it (tools/manifest-v40.mjs oprBody, a test developer key) -
// rebuilt here because that module also reads packages/nextblock, which is not in this tree
const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const OPR_BODY = { gameName: OPR_NAME, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(OPR_CORE_HASH), configs: [fromHex(OPR_CONFIG_HASH)] }], runTicksMax: OPR_RUN_TICKS, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0,
  clients: [fromHex(hostedGameClient('orange-pill-run'))], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: OPR_TITLE, icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: OPR_RUN_TICKS, attempts: OPR_ATTEMPTS, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(OPR_CONFIG_HASH)], seatsPerTable: 0 },
  requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: PUB, devKeySet: undefined };
encodeManifestBody(OPR_BODY);
const OPR_TEST_MANIFEST = { ...OPR_BODY, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(OPR_BODY)), KEY)) };
function dayContract({ startMs = 1796083200000n, dayMs = DAY_ROUND_MS } = {}) {
  const b = (n) => new Uint8Array(32).fill(n);
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(OPR_TEST_MANIFEST), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b(4)] };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;
const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));

const RUNS = Number(process.env.C0_RUNS || 60);   // free entries of the day round, one fresh player key each
const TICKS = 10000;                              // each run so far

// kanban #4601: a day round's entry proof - the session key's signature, then the round key's
const dayProof = (e, session, sk) => { const id = entryId(e), o = new Uint8Array(128);
  o.set(ed25519.sign(entryProofDigest(id), session), 0); o.set(schnorr.sign(dayEntryPlayerDigest(id), sk), 64); return o; };
test('kanban #4666: a stranger\'s GET /day-board does not read every run nor replay moved runs on the seat\'s thread', { timeout: 280000 }, async () => {
  const clock = { now: Number(DAY0 + 700000n) };
  const reg = oprRegistration(OPR_TEST_MANIFEST);
  const node = await serve(openStore(':memory:'), { plugins: [reg], port: 0, funded: () => true, roundClock: () => clock.now });
  try {
    const r = node.round;
    // the seat holds the day's attested level (its committee's certificate): as day-level.js levelHeld answers it
    // (a flat day: on this tree the fixture's day, for this round, runs its core's levelSeed past the version-40 per-call allocation count, which
    // leaves the board with no level and so with nothing replayed - a level any seat derives is what this measures under)
    node.dayLevels.levelHeld = () => ({ levelHash: '11'.repeat(32), dayStartS: Number(DAY0 / 1000n), candles: day.candles.map(([t]) => [t, 6200000, 6200000, 6200000, 6200000]) });
    const c = dayContract();
    const rid = r.open(c);
    r.dayGate = () => ({ ok: true });
    const j = Number(ticksGone(DAY0, BigInt(clock.now)));
    const runs = [];
    for (let n = 0; n < RUNS; n++) {
      const session = ed25519.utils.randomSecretKey();
      const sk = schnorr.utils.randomSecretKey(), pk = schnorr.getPublicKey(sk);   // kanban #4601: a round key that signs its entry
      const e = { roundId: rid, playerPubkey: pk, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
        joinTick: j, attempt: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
        feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH };
      r.enter(e, { proof: dayProof(e, session, sk) });
      const run = { eid: entryId(e), session, prev: GENESIS, next: j };
      run.post = (k) => {
        const b = { roundId: rid, entryId: run.eid, previousHash: run.prev, firstTick: run.next, ticks: Array.from({ length: k }, (_, i) => [((run.next + i + n) % 40) < 3 ? 1 : 0, 0, 0, 0, 0]), liquidations: [], loads: [] };
        r.batch(encodeInputBatch(b), ed25519.sign(batchId(b), run.session)); run.prev = batchId(b); run.next += k;
      };
      for (let t = 0; t < TICKS; t += 2000) run.post(2000);
      runs.push(run);
    }
    const base = `http://127.0.0.1:${node.port}`;
    let asks = 0;   // each ask a query of its own, so the door cache answers none of them: the board itself is measured
    const ask = async () => {
      let last = performance.now(), held = 0;
      const tick = setInterval(() => { const now = performance.now(); held = Math.max(held, now - last); last = now; }, 5);
      const t0 = performance.now();
      const res = await fetch(`${base}/day-board?round=${toHex(rid)}&ask=${++asks}`);
      const body = await res.json().catch(() => ({}));
      const ms = performance.now() - t0;
      await new Promise((ok) => setTimeout(ok, 15));
      clearInterval(tick);
      const one = body && Array.isArray(body.runs) ? body.runs[0] : null;
      return { status: res.status, held: Math.round(held), ms: Math.round(ms), runs: body && body.runs ? body.runs.length : null, level: !!(body && body.level), ticks: one ? one.ticks : null, why: one && one.why ? String(one.why).slice(0, 80) : undefined };
    };
    // RULED #5363 (kanban #5144): the seed is derived off the seat's thread once the level is held - until then the board is "not ready"
    // (503), never refused; the first board that answers is the one measured
    let first = null;
    for (let i = 0; i < 240; i++) {
      first = await ask();                           // every run replayed once (dayRuns), once the level is there
      if (first.status !== 503) break;
      await new Promise((ok) => setTimeout(ok, 500));
    }
    const same = [];
    for (let i = 0; i < 3; i++) same.push(await ask());   // nothing changed: no replay - yet every tick table is read again
    runs[0].post(1);
    const moved = await ask();                       // one run moved one tick: that run replayed from its start again
    for (const run of runs) run.post(1);             // every run one tick on (one 1-tick signed batch each, as cheap /play frames)
    const allMoved = await ask();                    // every run replayed from its start again, in this one GET
    console.log('  FACTS c0-3:', JSON.stringify({ runs: RUNS, ticksEach: TICKS, first, same, moved, allMoved }));
    assert.equal(first.status, 200, `the day board answers (${JSON.stringify(first)})`);
    assert.ok(first.level, 'the seat holds the day\'s level (else nothing is replayed)');
    const worst = Math.max(...same.map((x) => x.held), moved.held, allMoved.held);
    assert.ok(first.held < 100, `the first GET held the seat's thread ${first.held} ms`);
    // the replays still come, from the board's worker: a run is shown replayed, whole, with no refusal
    let done = null, last = performance.now(), between = 0;
    const watch = setInterval(() => { const now = performance.now(); between = Math.max(between, now - last); last = now; }, 5);
    for (let i = 0; i < 120 && !done; i++) {
      await new Promise((ok) => setTimeout(ok, 1000));
      const b = await (await fetch(`${base}/day-board?round=${toHex(rid)}`)).json();
      done = b.runs.find((x) => !x.replaying) || null;
    }
    clearInterval(watch);
    console.log('  FACTS 4666 replayed:', JSON.stringify({ done, between: Math.round(between) }));
    assert.ok(done, 'a run of the board was replayed off the thread');
    assert.ok(between < 100, `the board's replays held the seat's thread ${Math.round(between)} ms while they ran`);
    assert.equal(done.why, undefined, `the worker replayed it (${done.why})`);
    assert.ok(done.ticks >= TICKS, `the board counts its ticks (${done.ticks})`);
    assert.ok(worst < 100, `a stranger's GET /day-board of a day round with ${RUNS} runs of ${TICKS} ticks held the seat's thread ${worst} ms (unchanged: ${same.map((x) => x.held).join(', ')} ms; one tick later: ${moved.held} ms; every run one tick later: ${allMoved.held} ms) - every run's ticks read again on every ask, every moved run replayed from its start, no door cache`);
  } finally { await node.close(); }
});
