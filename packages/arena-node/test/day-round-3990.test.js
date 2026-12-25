// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3990 (step 5 of #3926; ruling 12010 on #3986, ruling 12050 on #3987): a seat hosting Orange Pill Run takes the day round's entries
// as the ruling says - from entry_open and with the level held, one attempt each, one run at a time, none from entry_close - receipts a run
// from its own join tick to join + 10,799 and not beyond, and replays it with the day's attested level and the seed its core derives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { replay } from '../src/replay.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { encodeRoundContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { toHex } from '../../arena-protocol/src/hash.js';
// A day round is a shared world at protocol 40, so each entry names the copied-run rule (§13D, ruled #3615/#3663; ported to 2.0 in
// fd30b78fd, after this test was written; kanban #3919).
import { COPIED_RUN_RULE_HASH_40 as COPIED_RUN_RULE_HASH } from '../../arena-protocol/src/copied-run.js';   // kanban #4093: a 40 day round binds the amended rule (ruling #4355)
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import * as sim from '../../orange-pill-run/src/sim/index.js';
import { checkLevel } from '../../orange-pill-run/src/level-check.mjs';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;
const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));

function seat(nowAt) {
  const clock = { now: Number(nowAt) };
  const r = new Round(openStore(), () => clock.now, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  const c = dayContract();
  const rid = r.open(c);
  return { r, c, rid, clock };
}
function player(n) {
  const session = ed25519.utils.randomSecretKey();
  const sk = schnorr.utils.randomSecretKey();   // kanban #4601: the round key, whose consent a day round's entry proof carries
  return { key: schnorr.getPublicKey(sk), sk, session, pub: ed25519.getPublicKey(session) };
}
// kanban #4601: a day round's entry proof - the session key's signature, then the round key's
const dayProof = (e, session, sk) => { const id = entryId(e), o = new Uint8Array(128);
  o.set(ed25519.sign(entryProofDigest(id), session), 0); o.set(schnorr.sign(dayEntryPlayerDigest(id), sk), 64); return o; };
// each entry under a session key of its own (one entry per session key); the player is his identity key
function enter(s, who, over) {
  const session = ed25519.utils.randomSecretKey();
  who.session = session; who.pub = ed25519.getPublicKey(session);
  const e = { roundId: s.rid, playerPubkey: who.key, sessionPubkey: who.pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH, ...over };
  s.r.enter(e, { proof: dayProof(e, who.session, who.sk) });
  return e;
}
const why = (f) => { try { f(); return 'taken'; } catch (e) { return e.message; } };
const msAt = (tick) => DAY0 + msForTicks(BigInt(tick)).ms;

test('#3990 the day round\'s door: entry_open and the level, one attempt each, one run at a time, nothing from entry_close', () => {
  const s = seat(DAY0 + 300000n);
  const a = player(1), b = player(2);
  assert.ok(s.r.dayOf(s.c), 'the seat reads the round as a day round');
  assert.match(why(() => enter(s, a, { attempt: 0, joinTick: ticksGone(DAY0, BigInt(s.clock.now)) })), /takes entries from/, 'before entry_open');
  s.clock.now = Number(DAY0 + 700000n);
  let held = false;
  s.r.dayGate = () => (held ? { ok: true } : { ok: false, why: 'this seat does not hold the day\'s attested level yet' });
  const j = ticksGone(DAY0, BigInt(s.clock.now));
  assert.match(why(() => enter(s, a, { attempt: 0, joinTick: j })), /attested level/, 'without the level');
  held = true;
  assert.equal(why(() => enter(s, a, { attempt: 0, joinTick: j })), 'taken');
  assert.match(why(() => enter(s, a, { attempt: 5, joinTick: j + 20000 })), /out of range/);
  assert.match(why(() => enter(s, a, { attempt: 1, joinTick: j + 10799 })), /one run at a time/);
  s.clock.now = Number(msAt(j + 10800) + 500n);
  const second = ticksGone(DAY0, BigInt(s.clock.now));
  assert.equal(why(() => enter(s, a, { attempt: 2, joinTick: second })), 'taken');
  assert.match(why(() => enter(s, a, { attempt: 2, joinTick: second + 20000 })), /already holds attempt 2/);
  assert.match(why(() => enter(s, a, { joinTick: second + 20000 })), /names its attempt/);
  // another player is counted apart; a free round only
  assert.equal(why(() => enter(s, b, { attempt: 2, joinTick: second })), 'taken');
  assert.match(why(() => enter(s, player(3), { attempt: 0, joinTick: second, stakeMsat: 1000n })), /free/);
  // the last entry: one before entry_close taken, at it refused
  const d = s.r.dayOf(s.c);
  s.clock.now = Number(d.entryCloseMs - 1n);
  assert.equal(why(() => enter(s, player(4), { attempt: 0, joinTick: ticksGone(DAY0, d.entryCloseMs - 1n) })), 'taken');
  s.clock.now = Number(d.entryCloseMs);
  assert.match(why(() => enter(s, player(5), { attempt: 0, joinTick: ticksGone(DAY0, d.entryCloseMs) })), /last entry was before/);
  s.clock.now = Number(DAY0 + 700000n);
  // every seat counts the same: a relayed (accepted) entry is held to the attempt rules too, not to this seat's clock
  const relayed = (over) => { a.session = ed25519.utils.randomSecretKey(); a.pub = ed25519.getPublicKey(a.session); const e = { roundId: s.rid, playerPubkey: a.key, sessionPubkey: a.pub, stakeCommitment: b32(8), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH, ...over };
    return why(() => s.r.enter(e, { accepted: true, proof: dayProof(e, a.session, a.sk) })); };
  assert.match(relayed({ attempt: 2, joinTick: second + 30000 }), /already holds attempt 2/);
  assert.equal(relayed({ attempt: 3, joinTick: second + 30000 }), 'taken');
});

test('#3990 a run joined at tick j is taken to j + 10,799 and not beyond (the batch door)', () => {
  const s = seat(DAY0 + 700000n);
  s.r.dayGate = () => ({ ok: true });
  const a = player(1), j = ticksGone(DAY0, BigInt(s.clock.now));
  const e = enter(s, a, { attempt: 0, joinTick: j }), eid = entryId(e);
  let prev = GENESIS;
  const post = (from, n) => {
    const b = { roundId: s.rid, entryId: eid, previousHash: prev, firstTick: from, ticks: Array.from({ length: n }, () => [0, 0, 0, 0, 0]), liquidations: [], loads: [] };
    const bytes = encodeInputBatch(b);
    const got = why(() => s.r.batch(bytes, ed25519.sign(batchId(b), a.session)));
    if (got === 'taken') prev = batchId(b);
    return got;
  };
  for (let t = j; t < j + 10800; t += 600) assert.equal(post(t, 600), 'taken', `ticks ${t}..${t + 599}`);
  assert.match(post(j + 10800, 1), /run ends at tick/, 'one tick past the run');
});

test('#3990 a day round\'s run is replayed with its own clock and the attested level; its core derives the seed', () => {
  const s = seat(DAY0 + 700000n);
  const rid = roundId(s.c);
  assert.equal(toHex(rid), toHex(s.rid));
  const candles = day.candles;
  // the level source a seat sets (server.js: the held certificate's candles, the seed by the core in its sandbox)
  let asked = 0;
  setDayLevelSource((contract, core) => {
    asked++;
    const got = sandboxFor(core).call('levelSeed', { candles, roundId: toHex(roundId(contract)), config: {} });
    return { candles, seed: got.seed };
  });
  try {
    const found = pluginForRound(s.c, s.r.plugins);
    assert.equal(found.ok, true, found.why);
    assert.equal(found.core.ownClock, true);
    assert.ok(asked >= 1);
    const want = checkLevel(candles, toHex(rid));
    assert.equal(found.core.level.seed, want.seed, 'the core\'s seed is the old service\'s level check');
    // the scripted player, joined at tick j of the day, replayed: the same outcome and score as the page's own simulation
    const L = sim.buildLevel(candles, want.seed, 'opr-6');
    const cfg = { ...sim.BOT_CONFIGS[0] }, { log } = sim.recordLog(L, (w) => sim.botInput(w, cfg));
    const res = sim.runLog(L, log, { maxSteps: sim.MAX_STEPS });
    const j = 50000, ticks = [];
    for (let t = 0; t < res.steps; t++) ticks.push({ tick: j + t, words: [log.presses.some(([d, u]) => d <= t && t < u) ? 1 : 0, 0, 0, 0, 0] });
    const core = { ...found.core, config: found.config, runTicks: found.runTicks };
    const got = replay({ ticks, liquidations: [] }, { joinTick: j }, { core, seedWord: 0 });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual([got.outcome, got.score], [res.finished ? 'DELIVERED' : 'FAILED', res.total]);
    assert.ok(got.bot && Number.isFinite(got.bot.score));
    // a transcript past the entry's own run is refused
    const long = Array.from({ length: 10801 }, (_, t) => ({ tick: j + t, words: [0, 0, 0, 0, 0] }));
    assert.match(replay({ ticks: long, liquidations: [] }, { joinTick: j }, { core, seedWord: 0 }).why, /run ends at tick/);
    // the hold line comes from the core
    assert.equal(sandboxFor(found.core).meta.botHoldAbove, 70);
  } finally { setDayLevelSource(null); }
});

test('#7586: a round asked about while its game was not hosted is read as a day round once it is', () => {
  const s = seat(DAY0 + 300000n);
  const bytes = encodeRoundContract(s.c), id = toHex(s.c.gameId), game = s.r.plugins.get(id);
  s.r.plugins.delete(id);
  assert.equal(s.r.dayOf(bytes), null);
  s.r.plugins.set(id, game);
  s.r.forgetGameAnswers();
  assert.ok(s.r.dayOf(bytes), 'the answer given without the game is not kept');
});
