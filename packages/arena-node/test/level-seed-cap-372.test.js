// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5219, #5363: a player never spends an attempt on a day level that does not exist yet, and nobody can load a seat down by asking for
// levels. Measured before: 24 rounds asked were 24 derivations at once. The core here is a stand-in whose calls the test answers itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { replay, replayInWorker, RunInProgress } from '../src/replay.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';
import { LevelSeeds, NOT_READY_SAID, REFUSED_SAID, LEVEL_SEED_AT_ONCE, LEVEL_SEED_QUEUE_MAX, LEVEL_SEED_RETRY_MS, LEVEL_SEED_RETRY_MAX_MS, LEVEL_SEED_REFUSED_MS } from '../src/level-seed.js';
import { STATE_SAID } from '../src/core-depth.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { coreTreeHashHex } from '../src/core-hash.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, ORIENTATION, LIVE_COUNT, DUTY_KIND, manifestBodyId, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { DAY_LEVEL_VALUE_ID } from '../../arena-protocol/src/day-level.js';
import { OPR_DONATION_SET } from '../../orange-pill-run/plugin/opr.js';
import { entryId, roundId, encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, dayEntryPlayerDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { ticksGone, dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const NO_ANSWER = 'the core did not stop within 120000 ms (levelSeed)';
const CORE = { sourceHash: 'aa', v40: true };
const rh = (i) => i.toString(16).padStart(64, '0');
const turn = () => new Promise((r) => setImmediate(r));
const seat = () => {
  const calls = [], clock = { t: 1000 };
  const state = { live: 0, peak: 0 };
  const box = { meta: {}, callAsync: (name, { roundId }) => new Promise((ok, fail) => {
    state.live++; state.peak = Math.max(state.peak, state.live);
    calls.push({ round: parseInt(roundId, 16), ok: (seed = 7) => { state.live--; ok({ seed, k: 0 }); }, fail: (why) => { state.live--; fail(new Error(why)); } });
  }) };
  const seeds = new LevelSeeds({ store: { seedKept: () => null, keepSeed() {} }, sandboxOf: () => box, now: () => clock.t, log: () => {} });
  const ask = (i, more = {}) => seeds.ask({ roundHex: rh(i), core: CORE, config: {}, candles: [], candlesHash: 'c', ...more });
  const pending = (i) => seeds.pending(rh(i), CORE, {});
  // answers every call until none is left; returns the order in which the rounds were derived
  const drain = async () => { for (let n = 0; ; n++) { await turn(); if (!calls[n]) return calls.map((c) => c.round); calls[n].ok(); } };
  return { seeds, calls, clock, state, ask, pending, drain };
};

test('#372 a: 24 rounds asked are never more than two derivations at once, and every one of them gets its seed', async () => {
  const s = seat();
  for (let i = 0; i < 24; i++) assert.deepEqual(s.ask(i), { ready: false, why: NOT_READY_SAID });
  await turn();
  assert.equal(LEVEL_SEED_AT_ONCE, 2);
  assert.equal(s.calls.length, 2, 'the others wait');
  assert.equal((await s.drain()).length, 24);
  assert.equal(s.state.peak, 2);
  for (let i = 0; i < 24; i++) assert.deepEqual(s.ask(i), { ready: true, seed: 7, k: 0 });
});

test('#372 a: a waiting round asked again is one derivation', async () => {
  const s = seat();
  for (let i = 0; i < 4; i++) { s.ask(i); s.ask(i); }
  await turn();
  s.ask(3);
  assert.deepEqual(await s.drain(), [0, 1, 2, 3]);
});

test('#372 a: the open round that closes soonest is derived first, a closed one after every open one', async () => {
  const s = seat();
  s.ask(1, { closed: true, closesAt: 10 });
  s.ask(2, { closesAt: 900 });   // its close is past: closed, whatever was said
  s.ask(3, { closesAt: 9000 });
  s.ask(4);
  s.ask(5, { closesAt: 5000 });
  s.ask(6, { closed: true, closesAt: 20000 });
  assert.deepEqual(await s.drain(), [5, 3, 4, 1, 2, 6]);
});

test('#372 a: a waiting round that is asked again counts with what was said last', async () => {
  const s = seat();
  s.ask(1, { closesAt: 2000 }); s.ask(2, { closesAt: 3000 }); s.ask(3, { closesAt: 4000 }); s.ask(4, { closesAt: 5000 });
  await turn();
  s.ask(3, { closed: true, closesAt: 4000 });
  assert.deepEqual(await s.drain(), [1, 2, 4, 3]);
});

test('#372 a: a full queue takes no less urgent round, and drops its least urgent one for a more urgent one', async () => {
  const s = seat();
  assert.equal(LEVEL_SEED_QUEUE_MAX, 32);
  s.ask(0, { closesAt: 1100 }); s.ask(1, { closesAt: 1100 });
  await turn();
  for (let i = 2; i < 2 + LEVEL_SEED_QUEUE_MAX; i++) s.ask(i, { closesAt: 5000 + i });
  const lastOne = 1 + LEVEL_SEED_QUEUE_MAX, dropped = s.pending(lastOne);
  assert.deepEqual(s.ask(100, { closed: true, closesAt: 10 }), { ready: false, why: NOT_READY_SAID }, 'not refused: asked again later');
  assert.equal(s.pending(100), null, 'no place in the queue for it');
  assert.deepEqual(s.ask(101, { closesAt: 2000 }), { ready: false, why: NOT_READY_SAID });
  assert.equal(await dropped, null);
  assert.equal(s.pending(lastOne), null);
  const order = await s.drain();
  assert.equal(order.length, 2 + LEVEL_SEED_QUEUE_MAX);
  assert.equal(order[2], 101, 'the urgent newcomer is next');
  assert.ok(!order.includes(100) && !order.includes(lastOne));
});

test('#372 a: each further try without an answer waits twice as long, up to ten minutes; an answer starts over', async () => {
  const s = seat();
  // one try that ends as `end` says, then nothing before `wait` is over and one derivation when it is
  const after = async (end, wait, more) => {
    const n = s.calls.length;
    end(s.calls[n - 1]);
    await turn();
    s.clock.t += wait - 1;
    s.ask(1, more); await turn();
    assert.equal(s.calls.length, n, `not before ${wait} ms`);
    s.clock.t += 1;
    s.ask(1, more); await turn();
    assert.equal(s.calls.length, n + 1, `after ${wait} ms`);
  };
  s.ask(1); await turn();
  const none = (c) => c.fail(NO_ANSWER);
  let wait = LEVEL_SEED_RETRY_MS;
  for (let i = 0; i < 10; i++) { await after(none, Math.min(wait, LEVEL_SEED_RETRY_MAX_MS)); wait *= 2; }
  assert.equal(LEVEL_SEED_RETRY_MAX_MS, 600000);
  // a refusal that may not come again keeps its minute, and the count starts over
  await after((c) => c.fail('the core said no'), LEVEL_SEED_REFUSED_MS);
  await after(none, LEVEL_SEED_RETRY_MS);
  await after(none, LEVEL_SEED_RETRY_MS * 2);
  // a seed starts it over too (the next derivation is of other candles)
  s.calls.at(-1).ok(); await turn();
  s.ask(1, { candlesHash: 'd' }); await turn();
  await after(none, LEVEL_SEED_RETRY_MS, { candlesHash: 'd' });
});

test('#372 a: a core that keeps too many bytes of state is refused for good, by its own count', async () => {
  const s = seat();
  s.ask(1); await turn();
  s.calls[0].fail(STATE_SAID);
  await turn();
  s.clock.t += 10 * LEVEL_SEED_RETRY_MAX_MS;
  assert.deepEqual(s.ask(1), { ready: false, why: REFUSED_SAID });
  await turn();
  assert.equal(s.calls.length, 1);
});

// (c) a day round is not replayed without its level. The core here plays on when it is handed none: whatever it answers then is not the run
const coreOf = (name, seeds) => {
  const src = `export const CORE = { name: '${name}', RUN_TICKS: 600, INPUT_WORDS: 5, ${seeds ? 'levelSeed() { return { seed: 7, k: 0 }; },' : ''}
    start(seed, config, opts) { return { n: 0, lv: (opts && opts.level && opts.level.seed) || 0 }; }, step(st) { st.n++; },
    result(st) { return { outcome: 'DELIVERED', score: st.n + st.lv }; }, stateHash(st) { return String(st.n); }, eventsOf() { return { count: {}, before() {} }; } };\n`;
  const file = join(mkdtempSync(join(tmpdir(), 'l372-')), 'core.mjs');
  writeFileSync(file, src);
  return { name, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(file).href, config: {} };
};
// the core of an Orange Pill Run day round as the seat hands it to a replay (pluginForRound), with the program swapped for the one above
const dayCore = (program, level) => {
  const r = new Round(openStore(), () => Number(dayContract().startTimeMs) + 700000, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  setDayLevelSource(() => level);
  try {
    const found = pluginForRound(dayContract(), r.plugins);
    assert.equal(found.ok, true, found.why);
    const { sourceHash, root, v40, items, world, ...core } = found.core;
    return { ...core, ...program, runTicks: 600 };
  } finally { setDayLevelSource(null); }
};
const RUN = { ticks: Array.from({ length: 20 }, (_, tick) => ({ tick, words: [0, 0, 0, 0, 0] })), liquidations: [], loads: [], samples: [], tapes: [] };
const all = async (core) => {
  const live = new RunInProgress({ joinTick: 0 }, { core, seedWord: 1 });
  return [replay(RUN, { joinTick: 0 }, { core, seedWord: 1 }), await replayInWorker(RUN, { joinTick: 0 }, { core, seedWord: 1 }), live];
};

test('#372 c: a day round is not replayed without its level - not by the close, the worker or the warm run', async () => {
  const program = coreOf('lenient', true);
  for (const got of await all(dayCore(program, null))) {
    assert.equal(got.ok, false, `scored without a level: ${got.score}`);
    assert.match(got.why, /^not ready/);
    assert.equal(got.notReady, true, 'said as "asked again", not as a run that does not replay');
  }
  const [direct, worker, live] = await all(dayCore(program, { candles: [], seed: 7 }));
  assert.equal(direct.ok, true, direct.why);
  assert.equal(worker.score, direct.score);
  assert.equal(live.ok, true, live.why);
});

test('#372 c: a day round whose core derives no level seed is replayed as before', async () => {
  for (const got of await all(dayCore(coreOf('seedless', false), null))) assert.equal(got.ok, true, got.why);
});

// ------------------------------------------------------------ the door: POST /entry of a day round whose level is not there yet
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;   // 2026-12-01 00:00:00 UTC
const S = Number(DAY0 / 1000n) - 86400;
// a day game whose core's level seed, by the held candle, is found (2), throws (1: may pass on a later try) or is refused by the core's own count
const doorDir = mkdtempSync(join(tmpdir(), 'level-door-372-'));
writeFileSync(join(doorDir, 'core.js'), `export const CORE = {
  name: 'door-day', RUN_TICKS: 10800, INPUT_WORDS: 5,
  levelSeed(candles) {
    if (candles[0][1] === 2) return { seed: 1, k: 0 };
    if (candles[0][1] === 1) throw new Error('not this time');
    let x = null; for (let i = 0; i < 100000000; i++) x = { i };
    return { seed: 1, k: 0 };
  },
  eventsOf() { return { before() {}, count: {} }; },
  start() { throw new Error('no run'); },
  step() {}, stateHash() { return '00'.repeat(32); }, result() { return { outcome: 'DELIVERED', score: 1 }; },
};
`);
const DOOR_HASH = coreTreeHashHex(doorDir);
const DOOR_CONFIG = { version: 'door-1' };
const DOOR_CONFIG_HASH = createHash('sha256').update(JSON.stringify(DOOR_CONFIG)).digest('hex');
const DEV = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x5e)]), format: 'der', type: 'pkcs8' });
const DEV_PUB = new Uint8Array(createPublicKey(DEV).export({ type: 'spki', format: 'der' }).subarray(-32));
const body = { gameName: 'door-day', version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.REPLAY,
  cores: [{ hash: fromHex(DOOR_HASH), configs: [fromHex(DOOR_CONFIG_HASH)] }], runTicksMax: 10800, roundPeriodMs: 0n,
  payoutRule: PAYOUT_RULE.RANK_CURVE, rankNumerator: 3, rankDenominator: 4, minScore: 0, clients: [], gameDonationSetId: donationSetId(OPR_DONATION_SET),
  info: { title: 'Door Day', icon: new Uint8Array(32), category: 'arcade', orientation: ORIENTATION.ANY, olderSelectable: false, liveCount: LIVE_COUNT.GAME },
  duty: [{ kind: DUTY_KIND.DAY, roundMs: 86400000n, entryMs: 86400000n, lateJoinMs: 0, players: 0, stakesSat: [0n], perDay: 1,
    runTicks: 10800, attempts: 5, entryOpenAfterS: 600, levelValueId: DAY_LEVEL_VALUE_ID }],
  roundFacts: { sharedWorld: [fromHex(DOOR_CONFIG_HASH)], seatsPerTable: 0 }, requiredProtocolVersion: TWO_ZERO_VERSION, gameDevPubkey: DEV_PUB, devKeySet: undefined };
const manifest = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), DEV)) };
const registration = { name: 'door-day', manifest, gameId: gameIdOf(manifest), donationSet: OPR_DONATION_SET,
  cores: new Map([[DOOR_HASH, { name: 'door-day', hash: DOOR_HASH, url: pathToFileURL(join(doorDir, 'core.js')).href, root: pathToFileURL(doorDir + '/').href,
    runTicks: 10800, configs: new Map([[DOOR_CONFIG_HASH, { ...DOOR_CONFIG }]]) }]]) };

function doorContract(n, node = b32(4)) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(DOOR_CONFIG_HASH), simCoreHash: fromHex(DOOR_HASH),
    startTimeMs: DAY0, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xf0 + n), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: DAY0 - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [node] };
  c.entryCloseMs = dayEntryCloseMs(DAY0, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

// a seat on the loopback; candle = the held level's candle price (null: no attested level held). The seat's own dayGate runs.
async function withDoor(run) {
  // the federation runs the Arena lock (the door asks its module version before anything about the day)
  const stakeLocks = { moduleVersion: async () => ({ major: 1, minor: 100 }) };
  const seat = await serve(openStore(':memory:'), { port: 0, plugins: [registration], funded: () => true, stakeLocks });
  const said = [], log0 = console.log;
  console.log = (...a) => { const s = a.join(' '); if (s.includes('[day-round]')) said.push(s); return log0(...a); };
  try {
    const r = seat.round, candleOf = new Map();
    let now = Number(DAY0 + 700000n);
    r.now = () => now;
    seat.dayLevels.levelHeld = (rid) => {
      const k = typeof rid === 'string' ? rid : toHex(rid), candle = candleOf.get(k);
      return candle == null ? null : { levelHash: k, dayStartS: S, candles: [[S, candle, candle, candle, candle]] };
    };
    const url = (path) => `http://127.0.0.1:${seat.port}${path}`;
    const open = (c, candle) => { candleOf.set(toHex(roundId(c)), candle); return r.open(c); };
    const post = async (rid) => {
      const session = ed25519.utils.randomSecretKey(), sk = schnorr.utils.randomSecretKey();
      const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(sk), sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n,
        donationMsat: 0n, joinTick: ticksGone(DAY0, BigInt(now)) + 60, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0),
        stakeLockOutpoint: { txid: b32(0), outIdx: 0n }, feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
      const id = entryId(e), proof = new Uint8Array(128);
      proof.set(ed25519.sign(entryProofDigest(id), session), 0); proof.set(schnorr.sign(dayEntryPlayerDigest(id), sk), 64);
      // that gate asks the federation in the background and refuses the call that started the ask: send again once it has the answer
      let res, why;
      do {
        res = await fetch(url('/entry'), { method: 'POST', headers: { [ENTRY_PROOF_HEADER]: toHex(proof) }, body: encodeEntryContract(e) });
        why = (await res.text()).slice(0, 200);
      } while (res.status === 409 && why.includes('asked now'));
      const stored = (await fetch(url(`/entry?id=${toHex(id)}`))).status;
      return { status: res.status, why, stored };
    };
    await run({ seat, open, post, url, said, at: (ms) => { now = Number(DAY0 + BigInt(ms)); } });
  } finally {
    console.log = log0;
    await seat.close();
  }
}
const until = async (ok) => { while (!(await ok())) await new Promise((r) => setTimeout(r, 50)); };

test('#372 door: no seed yet is answered 503 "being prepared" and no entry is stored', { timeout: 120000 }, async () => {
  await withDoor(async ({ seat, open, post }) => {
    const flaky = await post(open(doorContract(1), 1));   // the level is held, its seed is not derived
    assert.equal(flaky.status, 503, flaky.why);
    assert.match(flaky.why, /being prepared/);
    assert.equal(flaky.stored, 404, 'no entry, so no attempt');
    const none = await post(open(doorContract(2, seat.round.identity.pubkey), null));   // no attested level held yet
    assert.equal(none.status, 503, none.why);
    assert.match(none.why, /being prepared/);
    assert.equal(none.stored, 404);
  });
});

test('#372 door: a level seed the core\'s own count refused is answered 409, not "being prepared"', { timeout: 120000 }, async () => {
  await withDoor(async ({ open, post, said }) => {
    const rid = open(doorContract(3), 9100000);
    const first = await post(rid);
    assert.equal(first.status, 503, first.why);
    await until(() => said.some((s) => s.includes(toHex(rid).slice(0, 16)) && s.includes('no level seed from its core')));
    const got = await post(rid);
    assert.equal(got.status, 409, got.why);
    assert.doesNotMatch(got.why, /being prepared/);
    assert.equal(got.stored, 404);
  });
});

test('#372 door: the entry is taken (201) once the seed is held', { timeout: 120000 }, async () => {
  await withDoor(async ({ open, post, url }) => {
    const rid = open(doorContract(4), 200);
    const first = await post(rid);
    assert.equal(first.status, 503, first.why);
    assert.equal(first.stored, 404);
    await until(async () => (await fetch(url(`/day-board?round=${toHex(rid)}`))).status === 200);
    const got = await post(rid);
    assert.equal(got.status, 201, got.why);
    assert.equal(got.stored, 200);
  });
});

test('#372 door: a VOID round is refused 400 as before', { timeout: 120000 }, async () => {
  await withDoor(async ({ seat, open, post, at }) => {
    const rid = open(doorContract(5, seat.round.identity.pubkey), null);
    at(3600000);
    const got = await post(rid);
    assert.equal(got.status, 400, got.why);
    assert.match(got.why, /VOID/);
    assert.equal(got.stored, 404);
  });
});
