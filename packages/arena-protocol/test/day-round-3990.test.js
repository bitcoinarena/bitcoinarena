// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3990 (step 5 of #3926; ruling 12010 on #3986, ruling 12050 on #3987): the day round's rules from its contract and its game's signed
// manifest - which round is one, its times, an entry as one attempt, the run clock from the entry's own join tick, one run at a time, the last
// entry, the objection window from round_end, the ranking and the hoster order per entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { manifestBodyId, gameIdOf } from '../src/manifest.js';
import { encodeEntryContract, decodeEntryContract, entryId, lastTickOfRun, runTicksForEntry, encodeRoundContract, decodeRoundContract } from '../src/contracts.js';
import { roundEndMs, startDeadlineOf } from '../src/first-mark.js';
import { windowsOf } from '../src/window.js';
import { msForTicks } from '../src/tick.js';
import { NETWORK_ID_REGTEST } from '../src/genesis-ids.js';
import { fromHex, toHex } from '../src/hash.js';
import { dayRoundOf, dayEntryCloseMs, dayEntryFits, dayLastTick, dayRanking, dayHosterOrder, ticksGone, levelDayOfRound, DAY_ROUND_MS } from '../src/day-round.js';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';

const KEY = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 0x3d)]), format: 'der', type: 'pkcs8' });
const PUB = new Uint8Array(createPublicKey(KEY).export({ type: 'spki', format: 'der' }).subarray(-32));
const body = oprBody(PUB);
export const OPR_TEST_MANIFEST = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), KEY)) };
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;   // 2026-12-01 00:00:00 UTC

/** A day round of the test manifest starting at `startMs`, `dayMs` long. */
export function dayContract({ startMs = DAY0, dayMs = DAY_ROUND_MS, manifest = OPR_TEST_MANIFEST, ...over } = {}) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(manifest), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)], ...over };
  if (!over.entryCloseMs) c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}
const entry = (over = {}) => ({ roundId: b32(9), playerPubkey: b32(5), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
  joinTick: 0, worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
  feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), ...over });

test('#3990 which round is a day round: the UTC day, free, its run the template\'s, its entry close so every run ends inside the day', () => {
  const c = dayContract(), d = dayRoundOf(c, OPR_TEST_MANIFEST);
  assert.equal(d.ok, true, d.why);
  assert.equal(d.day.startMs, DAY0);
  assert.equal(d.day.endMs, DAY0 + 86400000n, 'round_end = start + 86,400 s');
  assert.equal(roundEndMs(c), d.day.endMs, 'every seat closes it at the day\'s end (first-mark.js roundEndMs)');
  const span = msForTicks(10800n + 2n * 900n);
  assert.equal(d.day.entryCloseMs, DAY0 + 86400000n - span.ms - (span.exact ? 0n : 1n), 'entry_close = round_end - (run_ticks x tick_ms + 2 x start_deadline)');
  assert.equal(d.day.entryOpenMs, DAY0 + 600000n);
  assert.equal(d.day.voidAfterMs, DAY0 + 3600000n);
  assert.deepEqual([d.day.runTicks, d.day.attempts], [10800, 5]);
  // the bytes ride: a day round is an ordinary contract, nothing added to it
  assert.deepEqual(dayRoundOf(decodeRoundContract(encodeRoundContract(c)), OPR_TEST_MANIFEST).day, d.day);
  // a game without the day shape: not a day round, nothing of the file applies
  assert.equal(dayRoundOf(c, { ...OPR_TEST_MANIFEST, duty: undefined }), null);
  // a round of the day game that does not fit is refused by name
  const why = (over) => (dayRoundOf(dayContract(over), OPR_TEST_MANIFEST) || {}).why || '';
  assert.match(why({ stakeMsat: 100000n }), /free/);
  assert.match(why({ protocolVersion: 39 }), /protocol 40/);
  assert.match(why({ blockTicks: 9000 }), /10800 ticks/);
  assert.match(why({ startMs: DAY0 + 3600000n }), /00:00:00 UTC/);
  assert.match(why({ entryCloseMs: DAY0 + 3600000n }), /UTC day/);
  assert.match(why({ entryCloseMs: c.entryCloseMs - 1n }), /UTC day/);
  // the objection window is the one window, 600 s from round_end (item 9): + 599 s inside, + 601 s outside
  const w = windowsOf(c);
  assert.equal(w.openMs, d.day.endMs);
  assert.equal(w.closeMs, d.day.endMs + 600000n);
  assert.ok(d.day.endMs + 599000n < w.closeMs && d.day.endMs + 601000n > w.closeMs);
  assert.equal(w.finalAfterMs, d.day.endMs + 605000n);
});

test('#3990 a regtest devnet may run a shorter day that divides 86,400 s; any other network only the UTC day', () => {
  const short = dayContract({ startMs: DAY0 + 3600000n, dayMs: 3600000n });
  const d = dayRoundOf(short, OPR_TEST_MANIFEST);
  assert.equal(d.ok, true, d.why);
  assert.equal(d.day.dayMs, 3600000n);
  assert.equal(levelDayOfRound(d.day), Number(DAY0 / 1000n) - 86400, 'the level is the UTC day before the one it falls in');
  assert.equal(levelDayOfRound(dayRoundOf(dayContract(), OPR_TEST_MANIFEST).day), Number(DAY0 / 1000n) - 86400);
  const testnet = dayContract({ startMs: DAY0 + 3600000n, dayMs: 3600000n, networkId: b32(0x77) });
  assert.match(dayRoundOf(testnet, OPR_TEST_MANIFEST).why, /UTC day/);
  assert.match(dayRoundOf(dayContract({ startMs: DAY0 + 420000n, dayMs: 420000n }), OPR_TEST_MANIFEST).why, /UTC day/, 'not under 10 min');
});

test('#3990 an entry is one attempt: its index in the entry, in range, once per player', () => {
  const e = entry({ attempt: 3 });
  const bytes = encodeEntryContract(e), back = decodeEntryContract(bytes);
  assert.equal(back.attempt, 3);
  assert.equal(toHex(encodeEntryContract(back)), toHex(bytes));
  assert.notEqual(toHex(entryId(e)), toHex(entryId(entry({ attempt: 2 }))), 'the index is part of the entry\'s id');
  // an entry without one keeps its bytes (the marker is written only when named)
  assert.equal(toHex(encodeEntryContract(entry())), toHex(encodeEntryContract({ ...entry(), attempt: undefined })));
  assert.equal(decodeEntryContract(encodeEntryContract(entry())).attempt, undefined);
  // beside the bot mark
  assert.deepEqual([decodeEntryContract(encodeEntryContract(entry({ attempt: 0, bot: true }))).attempt, decodeEntryContract(encodeEntryContract(entry({ attempt: 0, bot: true }))).bot], [0, true]);
  const { day } = dayRoundOf(dayContract(), OPR_TEST_MANIFEST);
  const at = day.entryOpenMs + 60000n, join = ticksGone(day.startMs, at);
  const fits = (a, held = [], j = join) => dayEntryFits({ day, entry: { attempt: a, joinTick: j }, held, nowMs: at });
  assert.equal(fits(0).ok, true, fits(0).why);
  assert.match(fits(5).why, /out of range/);
  assert.match(fits(-1).why, /out of range/);
  assert.match(fits(undefined).why, /names its attempt/);
  assert.match(fits(2, [{ attempt: 2, joinTick: 0 }]).why, /already holds attempt 2/);
});

test('#3990 the run clock is the entry\'s own: ticks join .. join + 10,799; one run at a time; a join where the round\'s clock is', () => {
  const { day } = dayRoundOf(dayContract(), OPR_TEST_MANIFEST);
  const j = 1000000;
  assert.equal(dayLastTick(j, 10800), j + 10799);
  assert.equal(lastTickOfRun(j, 10800, true), j + 10799);
  assert.equal(runTicksForEntry(j, 10800, true), 10800);
  assert.throws(() => lastTickOfRun(j, 10800), /0 to 10799/, 'the series rule still holds for every other round');
  assert.equal(lastTickOfRun(0, 10800), 10799);
  const at = day.startMs + msForTicks(BigInt(j)).ms + 1000n;
  const fits = (joinTick, held = []) => dayEntryFits({ day, entry: { attempt: held.length, joinTick }, held, nowMs: at, slackMs: 10000n });
  assert.equal(fits(j).ok, true, fits(j).why);
  assert.match(fits(j - 2000).why, /the round's clock is at/, 'a join tick behind the round');
  // a second entry overlapping the first is refused; one at its end tick is taken
  assert.match(fits(j + 10799, [{ attempt: 0, joinTick: j }]).why, /one run at a time/);
  assert.equal(fits(j + 10800, [{ attempt: 0, joinTick: j }]).ok, true);
});

test('#3990 the last entry: at entry_close refused; one before it taken, and its run finishes before round_end', () => {
  const { day } = dayRoundOf(dayContract(), OPR_TEST_MANIFEST);
  const before = day.entryCloseMs - 1n, join = ticksGone(day.startMs, before);
  const late = dayEntryFits({ day, entry: { attempt: 0, joinTick: ticksGone(day.startMs, day.entryCloseMs) }, held: [], nowMs: day.entryCloseMs });
  assert.match(late.why, /last entry was before/);
  const last = dayEntryFits({ day, entry: { attempt: 0, joinTick: join }, held: [], nowMs: before });
  assert.equal(last.ok, true, last.why);
  // that run's last tick is due before round_end, with both start deadlines to spare
  const lastDue = day.startMs + msForTicks(BigInt(dayLastTick(join, day.runTicks))).ms;
  assert.ok(lastDue < day.endMs, `${lastDue} < ${day.endMs}`);
  // and before entry_open: refused
  assert.match(dayEntryFits({ day, entry: { attempt: 0, joinTick: 0 }, held: [], nowMs: day.entryOpenMs - 1n }).why, /takes entries from/);
});

test('#3990 the ranking: best entry per player, ties by the earlier end tick then the lower entry id; bots on their own board', () => {
  const runs = [
    { entryId: 'aa', player: 'p1', score: 500, endTick: 900, outcome: 'DELIVERED', bot: { score: 10 } },
    { entryId: 'ab', player: 'p1', score: 700, endTick: 5000, outcome: 'FAILED', bot: { score: 10 } },
    { entryId: 'b2', player: 'p2', score: 700, endTick: 4000, outcome: 'DELIVERED', bot: { score: 20 } },
    { entryId: 'c1', player: 'p3', score: 700, endTick: 4000, outcome: 'DELIVERED', bot: { score: 0 } },
    { entryId: 'd1', player: 'p4', score: 999, endTick: 100, outcome: 'DELIVERED', bot: { score: 71 } },
    { entryId: 'e1', player: 'p5', score: 800, endTick: 100, outcome: 'DELIVERED', bot: { score: 0 }, declaredBot: true },
    { entryId: 'f1', player: 'p6', score: 9999, endTick: 1, outcome: null, bot: null },
  ];
  const b = dayRanking(runs, { holdAbove: 70 });
  assert.deepEqual(b.players.map((r) => [r.rank, r.player, r.entryId]), [[1, 'p2', 'b2'], [2, 'p3', 'c1'], [3, 'p1', 'ab']]);
  assert.deepEqual(b.automated.map((r) => [r.rank, r.player]), [[1, 'p4'], [2, 'p5']], 'above the hold line (70) or declared');
  assert.ok(!b.players.concat(b.automated).some((r) => r.player === 'p6'), 'a run still going is on no board');
  // exactly at the line is a player's
  assert.equal(dayRanking([{ entryId: 'x', player: 'q', score: 1, endTick: 1, outcome: 'FAILED', bot: { score: 70 } }], { holdAbove: 70 }).players.length, 1);
});

test('#3990 hosting: two entries of one round have their own hoster order', () => {
  const nodes = Array.from({ length: 7 }, (_, i) => b32(0x10 + i)), rid = b32(0x99);
  const a = dayHosterOrder(rid, b32(1), nodes).map(toHex), b = dayHosterOrder(rid, b32(2), nodes).map(toHex);
  assert.equal(a.length, 7);
  assert.deepEqual([...a].sort(), [...b].sort());
  assert.notDeepEqual(a, b);
  assert.deepEqual(dayHosterOrder(rid, b32(1), [...nodes].reverse()).map(toHex), a, 'the order is the hash\'s, not the list\'s');
});
