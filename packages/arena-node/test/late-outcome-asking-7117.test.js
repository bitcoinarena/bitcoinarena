// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN A SEAT ASKS FOR AN OUTCOME IT MISSED (kanban #7117, the critic's cases): late-outcome.js createLateOutcomes on a clock of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createLateOutcomes, saidNotHeld, ASKS_AT_ONCE, REFUND_ASK_PAUSE_MS } from '../src/late-outcome.js';
import { createSettleBackoff } from '../src/settle-backoff.js';
import { DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
import { outcomeNotHeldId } from '../../arena-protocol/src/outcome-held.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const rid = new Uint8Array(32).fill(7), D = 1_000_000;
const make = (o) => {
  let t = D + DEADLINE_VOID_GRACE_MS + 1;
  const now = () => t, lines = [];
  return { step: (ms) => { t += ms; }, now, lines, late: createLateOutcomes({ candidates: () => [rid], deadlineOf: () => D, now, log: (l) => lines.push(l),
    waits: createSettleBackoff({ now, firstMs: 30000, maxMs: 600000 }), ask: async () => ({ why: '0 of the 3' }), ...o }) };
};

test('#7117 a market whose game this seat hosts only a little after its start is asked for once it does', async () => {
  let hosted = false, asks = 0;
  const m = make({ deadlineOf: () => (hosted ? D : null), ask: async () => { asks++; return { taken: true }; } });
  await m.late.pass(); hosted = true; m.step(3600000); await m.late.pass(); await m.late.beforeRefund(rid);
  assert.equal(asks, 1);
});

test('#7117 a round that never has a deadline is looked up once', async () => {
  let looked = 0;
  const m = make({ deadlineOf: () => { looked++; return Infinity; } });
  await m.late.pass(); await m.late.pass(); await m.late.beforeRefund(rid);
  assert.deepEqual([looked, m.late.refundHeld(rid)], [1, null]);
});

test('#7117 a refund is held until enough seats answered that they held nothing, and has them asked again after a pause', async () => {
  let asks = 0, got = { why: 'nobody answered' };
  const m = make({ ask: async () => { asks++; return got; } });
  await m.late.pass(); m.step(REFUND_ASK_PAUSE_MS); await m.late.beforeRefund(rid);
  assert.equal(asks, 2, 'an ask nobody answered counted as one');
  assert.match(m.late.refundHeld(rid), /ask again/);
  await m.late.beforeRefund(rid); assert.equal(asks, 2, 'no pause between two asks');
  got = { why: '0 of the 3', none: true }; m.step(REFUND_ASK_PAUSE_MS); await m.late.beforeRefund(rid);
  assert.deepEqual([asks, m.late.refundHeld(rid)], [3, null]);
  m.step(REFUND_ASK_PAUSE_MS); await m.late.beforeRefund(rid); assert.equal(asks, 3, 'a settled question was asked again');
  const over = make({ ask: async () => ({ never: 'its first lock expires' }) });
  await over.late.beforeRefund(rid); assert.equal(over.late.refundHeld(rid), null);
});

test('#7117 "held none" counts by key: signed by a settlement seat over this round and deadline, once each', () => {
  const seat = (n) => ({ sk: new Uint8Array(32).fill(n), pk: schnorr.getPublicKey(new Uint8Array(32).fill(n)) });
  const [own, a, b, c, outside] = [1, 2, 3, 4, 9].map(seat), seats = [own, a, b, c].map((x) => x.pk), other = new Uint8Array(32).fill(8);
  const none = (p, x = {}) => { const s = { roundId: rid, deadlineMs: D, saidMs: D + 5, key: p.pk, ...x };
    return { round: toHex(rid), deadlineMs: String(D), held: x.held || null, against: [], none: { saidMs: s.saidMs, key: toHex(s.key), sig: toHex(schnorr.sign(outcomeNotHeldId({ roundId: s.roundId, deadlineMs: BigInt(s.deadlineMs), saidMs: BigInt(s.saidMs) }), p.sk)) } }; };
  const count = (...answers) => saidNotHeld(answers, { roundId: rid, deadlineMs: D, seats, own: own.pk });
  assert.equal(count(none(a), none(b), none(c)), 3);
  assert.equal(count(none(a), none(a, { saidMs: D + 9 })), 1, 'one seat at two addresses counted twice');
  assert.equal(count(none(outside), none(own)), 0, 'an outside node, or this seat itself, counted');
  assert.equal(count(none(outside, { key: a.pk }), none(a, { roundId: other }), none(a, { deadlineMs: D + 1 }), none(a, { saidMs: D - 1 })), 0);
  assert.equal(count(none(a, { held: { key: toHex(a.pk) } }), none(b, { held: { key: toHex(c.pk) } }), none(c)), 3, 'a held word nobody checked took a seat\'s signed answer away (kanban #7765)');
  assert.equal(saidNotHeld([none(a), none(b)], { roundId: rid, deadlineMs: D, seats, own: own.pk, gave: [toHex(a.pk)] }), 1, 'a seat whose word stands was counted as one that can give none');
  assert.equal(count(null, {}, 'x', { round: toHex(rid), deadlineMs: String(D), held: null, against: [] }, { none: { key: 5 } }, { none: { ...none(a).none, key: { toString: 1 } } }, { none: { ...none(a).none, sig: 'zz' } }), 0, 'an answer nobody signed counted');
});

test('#7117 a hundred VOID markets no seat answers for, 2 s each, keep a new one waiting under 30 s', async () => {
  const many = Array.from({ length: 100 }, (_, i) => new Uint8Array(32).fill(1).with(0, i)), last = new Uint8Array(32).fill(0xff);
  let at = null, most = 0; const waiting = [];
  const m = make({ candidates: () => [...many, last], ask: async (r) => { await new Promise((ok) => { waiting.push(ok); most = Math.max(most, waiting.length); }); if (r === last) at = m.now(); return { why: 'none' }; } });
  const t0 = m.now(); let over = false;
  const pass = m.late.pass().then(() => { over = true; });
  while (!over) { await new Promise((ok) => setImmediate(ok)); m.step(2000); waiting.splice(0).forEach((ok) => ok()); await new Promise((ok) => setImmediate(ok)); }
  await pass;
  assert.ok(at - t0 <= 30000, `the last one was answered after ${(at - t0) / 1000} s`);
  assert.equal(most, ASKS_AT_ONCE);
});

test('#7117 an ordinary decided market writes no line', async () => {
  const m = make({ ask: async () => ({ never: 'the market is FINAL here', quiet: true }) });
  await m.late.beforeRefund(rid);
  assert.deepEqual(m.lines, []);
});

test('#7117 the sweep and the refund door share one limit over all markets, and none is left out', async () => {
  const all = Array.from({ length: 40 }, (_, i) => new Uint8Array(32).fill(1).with(0, i));
  let now = 0, most = 0; const asked = new Set();
  const m = make({ candidates: () => all.slice(0, 20), ask: async (r) => { most = Math.max(most, ++now); asked.add(toHex(r)); await new Promise((ok) => setTimeout(ok, 5)); now--; if (r[0] % 7 === 0) throw new Error('no answer'); return { why: 'none' }; } });
  await Promise.all([m.late.pass(), ...all.map((r) => m.late.beforeRefund(r))]);
  assert.deepEqual([most, asked.size], [ASKS_AT_ONCE, 40]);
});
