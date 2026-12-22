// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5962: when a window a seat was drawn for ends without its word, the seat logs one line for that round
// (the short round id and the reason), never one per tick, at most once after a restart, and none when the seat signed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DrawnAttestor, DUE_AFTER_END_MS, READ_MS } from '../src/drawn-attestor.js';
import { MARKET_RULE } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const S = 1_797_721_200_000;
const E = S + 900_000;
const WINDOW = { startMs: BigInt(S), endMs: BigInt(E) };
const secretOf = (i) => { const s = new Uint8Array(32); s[31] = i + 1; return s; };
const KEYS = Array.from({ length: 7 }, (_, i) => toHex(schnorr.getPublicKey(secretOf(i))));
const verify = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };
const ridOf = (b) => new Uint8Array(32).fill(b);
const shortOf = (rid) => toHex(rid).slice(0, 16);

function fullSamples(from = S - 120_000, to = E) {
  const out = [];
  for (let t = from; t <= to; t += READ_MS) out.push({ atMs: BigInt(t), price: BigInt(4_700_000 + Math.floor((t - S) / 1000)) });
  return out;
}

function makeSeat(clock, opts = {}) {
  const logs = [];
  const seat = new DrawnAttestor({
    selfKey: KEYS[0],
    sign: (d) => schnorr.sign(d, secretOf(0)),
    verify,
    attestorsFor: () => KEYS,
    peersFor: () => [],
    due: () => [],
    hold: async () => false,
    readPrice: async () => null,
    now: () => clock.t,
    log: (m) => logs.push(m),
    ...opts,
  });
  return { seat, logs };
}

/** Drive a round through active due ticks and then past DUE_AFTER_END_MS so the window ends. */
async function finishRound(seat, clock, round, { dropAfter = false, extraTicks = 3 } = {}) {
  let active = true;
  seat.due = () => (active ? [round] : []);
  clock.t = Number(round.window.endMs) + 6000;
  for (let i = 0; i < extraTicks; i++) { await seat.pass(); clock.t += READ_MS; }
  if (dropAfter) active = false;
  clock.t = Number(round.window.endMs) + DUE_AFTER_END_MS + 1000;
  await seat.pass();
}

test('#5962 no reading at all logs one line with reason "no reading"', async () => {
  const rid = ridOf(0x11), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock);
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*no reading`));
});

test('#5962 read gap in window average logs one line with reason "read gap"', async () => {
  const rid = ridOf(0x12), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock);
  seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(S - 55_000) && s.atMs < BigInt(S - 10_000)));
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*read gap in start average`));
});

test('#5962 venue out (no readings and failing reads) logs one line with reason "venue out"', async () => {
  const rid = ridOf(0x13), clock = { t: S - 60_000 };
  const { seat, logs } = makeSeat(clock, { readPrice: async () => { throw new Error('HTTP 503'); } });
  for (let t = S - 60_000; t <= E; t += 60_000) { clock.t = t; await seat.readSample(); }
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*venue out.*HTTP 503`));
});

test('#5962 venue out during a gap logs "venue out" instead of generic "read gap"', async () => {
  const rid = ridOf(0x14), clock = { t: E - 60_000 };
  const { seat, logs } = makeSeat(clock, { readPrice: async () => { throw new Error('connection reset'); } });
  seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(E - 55_000) && s.atMs < BigInt(E - 10_000)));
  clock.t = E - 30_000;
  await seat.readSample();
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*venue out in end average.*connection reset`));
});

test('#5962 started too late (first reading after start average began) logs "started too late"', async () => {
  const rid = ridOf(0x15), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock);
  seat.samples = fullSamples(S - 20_000, E);
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*started too late`));
});

test('#5962 outcome rule failed (non-positive price) logs "outcome rule failed"', async () => {
  const rid = ridOf(0x16), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock);
  seat.samples = fullSamples().map((s) => ({ atMs: s.atMs, price: 0n }));
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*outcome rule failed`));
});

test('#5962 key not ready (sign throws) logs "key not ready"', async () => {
  const rid = ridOf(0x17), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock, { sign: () => { throw new Error('key locked'); } });
  seat.samples = fullSamples();
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*key not ready.*key locked`));
});

test('#5962 missing node key logs "key not ready"', async () => {
  const rid = ridOf(0x18), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock, { selfKey: '' });
  seat.samples = fullSamples();
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*key not ready.*missing node key`));
});

test('#5962 draw unavailable logs "draw unavailable" with reason from attestorsWhy', async () => {
  const rid = ridOf(0x19), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock, { attestorsFor: () => null, attestorsWhy: () => 'no census yet' });
  seat.samples = fullSamples();
  await finishRound(seat, clock, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*draw unavailable.*no census yet`));
});

test('#5962 source market: read failed logs "source read failed"', async () => {
  const rid = ridOf(0x1a), clock = { t: E + 6000 };
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  const { seat, logs } = makeSeat(clock, { runSource: async () => ({ ok: false, why: 'timeout' }) });
  await finishRound(seat, clock, r);
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*source read failed.*timeout`));
});

test('#5962 source market: no matching outcome logs "source answered no matching outcome"', async () => {
  const rid = ridOf(0x1b), clock = { t: E + 6000 };
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] };
  const { seat, logs } = makeSeat(clock, { runSource: async () => ({ ok: true, out: 'Maybe' }) });
  await finishRound(seat, clock, r);
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*source answered no matching outcome`));
});

test('#5962 rising source market: missed opening logs "started too late"', async () => {
  const rid = ridOf(0x1c), clock = { t: S + 60_000 };
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.RISES }, outcomes: ['Up', 'Down'] };
  const { seat, logs } = makeSeat(clock, { opening: () => [r], runSource: async () => ({ ok: true, out: 100 }) });
  await seat.readStarts();
  await finishRound(seat, clock, r);
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*started too late.*missed opening`));
});

test('#5962 rising source market: failed opening read logs "source opening read failed"', async () => {
  const rid = ridOf(0x1d), clock = { t: S + 5_000 };
  const r = { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.RISES }, outcomes: ['Up', 'Down'] };
  const { seat, logs } = makeSeat(clock, { opening: () => [r], runSource: async () => ({ ok: false, why: 'HTTP 500' }) });
  await seat.readStarts();
  await finishRound(seat, clock, r);
  assert.equal(logs.length, 1, `expected 1 log line, got ${logs.length}: ${JSON.stringify(logs)}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*source opening read failed.*HTTP 500`));
});

test('#5962 signed round, not-drawn round, and peer disagreement after signing log nothing', async () => {
  const clock = { t: E + 6000 };
  let peerFetches = 0;
  const checked = new Set();
  const ridSigned = ridOf(0x21), ridNotDrawn = ridOf(0x22);
  const { seat, logs } = makeSeat(clock, {
    attestorsFor: (rid) => { const h = toHex(rid); checked.add(h); return h === toHex(ridNotDrawn) ? KEYS.slice(1) : KEYS; },
    peersFor: () => ['http://peer-1'],
    fetcher: async () => { peerFetches++; return { status: 404, json: async () => null }; },
  });
  seat.samples = fullSamples();
  seat.due = () => [{ roundId: ridSigned, window: WINDOW }, { roundId: ridNotDrawn, window: WINDOW }];
  await seat.pass();
  assert.ok(seat.served(ridSigned), 'the drawn round was signed');
  assert.equal(seat.served(ridNotDrawn), null, 'the non-drawn round was not signed');
  assert.ok(checked.has(toHex(ridNotDrawn)), 'the non-drawn round was checked');
  assert.ok(peerFetches > 0, 'combine actually asked peers and got no quorum');
  seat.due = () => [];
  clock.t = E + DUE_AFTER_END_MS + 1000;
  await seat.pass();
  assert.deepEqual(logs, [], 'signed and not-drawn rounds must log nothing');
});

test('#5962 a hole filled on a later pass signs and logs nothing', async () => {
  const rid = ridOf(0x23), clock = { t: E + 6000 };
  let feed = [];
  const { seat, logs } = makeSeat(clock, { readRecent: () => feed });
  seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(S - 55_000) && s.atMs < BigInt(S - 10_000)));
  seat.due = () => [{ roundId: rid, window: WINDOW }];
  await seat.pass();
  assert.equal(seat.served(rid), null, 'first pass had no fill yet');
  feed = Array.from({ length: 12 }, (_, i) => ({ cents: 4_690_000, atMs: S - 60_000 + i * 5000 }));
  clock.t += READ_MS;
  await seat.pass();
  assert.ok(seat.served(rid), 'second pass filled the hole and signed');
  seat.due = () => [];
  clock.t = E + DUE_AFTER_END_MS + 1000;
  await seat.pass();
  assert.deepEqual(logs, [], 'a round that recovered and signed must log nothing');
});

test('#5962 silent round logs once over many ticks and once at most after a restart', async () => {
  const db = new DatabaseSync(':memory:');
  const rid = ridOf(0x24), clock = { t: E + 6000 };
  const first = makeSeat(clock, { db });
  first.seat.due = () => [{ roundId: rid, window: WINDOW }];
  for (let i = 0; i < 5; i++) { await first.seat.pass(); clock.t += READ_MS; }
  assert.equal(first.logs.length, 0, 'not logged while the round is still due');
  // Expire past DUE_AFTER_END_MS with due() still returning it, then drop it and keep ticking
  clock.t = E + DUE_AFTER_END_MS + 1000;
  for (let i = 0; i < 4; i++) { await first.seat.pass(); clock.t += READ_MS; }
  first.seat.due = () => [];
  await first.seat.pass();
  assert.equal(first.logs.length, 1, `logged once over many ticks, got ${first.logs.length}`);
  assert.match(first.logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*no reading`));
  // Restart on the same database: must not log the round again
  const second = makeSeat(clock, { db });
  await finishRound(second.seat, clock, { roundId: rid, window: WINDOW }, { dropAfter: true });
  assert.deepEqual(second.logs, [], 'after restart the same round must not be logged again');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM drawn_silent WHERE round = ?').get(toHex(rid)).n, 1);
});

test('#5962 silent round dropped from due() logs once even before clock passes DUE_AFTER_END_MS', async () => {
  const rid = ridOf(0x25), clock = { t: E + 6000 };
  const { seat, logs } = makeSeat(clock);
  seat.due = () => [{ roundId: rid, window: WINDOW }];
  await seat.pass();
  assert.equal(logs.length, 0, 'not logged while still in due()');
  seat.due = () => [];
  await seat.pass();
  await seat.pass();
  assert.equal(logs.length, 1, `logged once when dropped from due(), got ${logs.length}`);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: .*no reading`));
});
