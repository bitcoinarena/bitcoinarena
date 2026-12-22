// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5962: when a drawn round leaves due() without this seat's word, log one line with the short round id and reason;
// never one per tick, none when signed, and throws from sign/runSource propagate as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DrawnAttestor, READ_MS } from '../src/drawn-attestor.js';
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

const fullSamples = (from = S - 120_000, to = E) => {
  const out = [];
  for (let t = from; t <= to; t += READ_MS) out.push({ atMs: BigInt(t), price: BigInt(4_700_000 + Math.floor((t - S) / 1000)) });
  return out;
};

function makeSeat(opts = {}) {
  const logs = [];
  const seat = new DrawnAttestor({
    selfKey: KEYS[0], sign: (d) => schnorr.sign(d, secretOf(0)), verify, attestorsFor: () => KEYS, peersFor: () => [],
    due: () => [], hold: async () => false, readPrice: async () => null, now: () => E + 6000, log: (m) => logs.push(m), ...opts,
  });
  return { seat, logs };
}

async function runUntilDropped(seat, round, passes = 3) {
  seat.due = () => [round];
  for (let i = 0; i < passes; i++) await seat.pass();
  seat.due = () => [];
  await seat.pass();
  await seat.pass();
}

test('#5962 no draw logs reason from attestorsWhy', async () => {
  const rid = ridOf(0x11);
  const { seat, logs } = makeSeat({ attestorsFor: () => null, attestorsWhy: () => 'no census yet' });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(no draw: no census yet\\)`));
});

test('#5962 window not read reports average and gap length (or no reading in force)', async () => {
  const ridGap = ridOf(0x12), ridNone = ridOf(0x13);
  const gap = makeSeat();
  gap.seat.samples = fullSamples().filter((s) => !(s.atMs > BigInt(E - 55_000) && s.atMs < BigInt(E - 10_000)));
  await runUntilDropped(gap.seat, { roundId: ridGap, window: WINDOW });
  assert.equal(gap.logs.length, 1);
  assert.match(gap.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridGap)}: no word signed \\(window not read \\(end average: 50 s gap\\)\\)`));

  const none = makeSeat();
  await runUntilDropped(none.seat, { roundId: ridNone, window: WINDOW });
  assert.equal(none.logs.length, 1);
  assert.match(none.logs[0], new RegExp(`\\[attest\\] ${shortOf(ridNone)}: no word signed \\(window not read \\(start average: no reading in force\\)\\)`));
});

test('#5962 no opening value logs once', async () => {
  const rid = ridOf(0x14);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: true, out: 'Up' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.RISES }, outcomes: ['Up', 'Down'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(no opening value\\)`));
});

test('#5962 source gave no answer logs its why', async () => {
  const rid = ridOf(0x15);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: false, why: 'timeout' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(source gave no answer: timeout\\)`));
});

test('#5962 source names no outcome logs once', async () => {
  const rid = ridOf(0x16);
  const { seat, logs } = makeSeat({ runSource: async () => ({ ok: true, out: 'Maybe' }) });
  await runUntilDropped(seat, { roundId: rid, window: WINDOW, source: { kind: 1, rule: MARKET_RULE.EQUALS }, outcomes: ['Yes', 'No'] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(source names no outcome\\)`));
});

test('#5962 outcome rule failure logs its why', async () => {
  const rid = ridOf(0x17);
  const { seat, logs } = makeSeat();
  seat.samples = fullSamples().map((s) => ({ atMs: s.atMs, price: 0n }));
  await runUntilDropped(seat, { roundId: rid, window: WINDOW });
  assert.equal(logs.length, 1);
  assert.match(logs[0], new RegExp(`\\[attest\\] ${shortOf(rid)}: no word signed \\(outcome rule: .*\\)`));
});

test('#5962 signed round and not-drawn round log nothing; silent round logs once and clears memory', async () => {
  const ridSigned = ridOf(0x21), ridNotDrawn = ridOf(0x22), ridSilent = ridOf(0x23);
  const checked = new Set();
  const { seat, logs } = makeSeat({
    attestorsFor: (rid) => { const h = toHex(rid); checked.add(h); return h === toHex(ridNotDrawn) ? KEYS.slice(1) : KEYS; },
  });
  seat.samples = fullSamples();
  await runUntilDropped(seat, { roundId: ridSigned, window: WINDOW });
  assert.ok(seat.served(ridSigned));
  await runUntilDropped(seat, { roundId: ridNotDrawn, window: WINDOW });
  assert.ok(checked.has(toHex(ridNotDrawn)));
  assert.deepEqual(logs, []);

  seat.samples = [];
  seat.due = () => [{ roundId: ridSilent, window: WINDOW }];
  for (let i = 0; i < 4; i++) await seat.pass();
  assert.equal(logs.length, 0, 'not logged while still in due()');
  assert.equal(seat.unsigned.size, 1);
  seat.due = () => [];
  await seat.pass();
  await seat.pass();
  assert.equal(logs.length, 1);
  assert.equal(seat.unsigned.size, 0, 'memory cleared after leaving due()');
});

test('#5962 a throwing sign propagates as at the base', async () => {
  const rid = ridOf(0x24);
  const { seat, logs } = makeSeat({ sign: () => { throw new Error('key locked'); } });
  seat.samples = fullSamples();
  seat.due = () => [{ roundId: rid, window: WINDOW }];
  await assert.rejects(() => seat.pass(), /key locked/);
  assert.deepEqual(logs, []);
});
