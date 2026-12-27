// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7078: EVERY WAY TO A SETTLEMENT ANSWER GOES THROUGH THE SAME QUEUE - one build at a time, a round asked by itself first, askers in turn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unwritten } from './settlement-writers.js';
import { LockSettlement, SUMMARY_BUILD_MS } from '../src/settlement.js';
import * as curve from '../src/curve.js';

const TX = 'aa'.repeat(32), ridOf = (i) => { const r = new Uint8Array(32); r[0] = 0x71; r[31] = i; return r; };
/** A seat whose builds are counted: `S.built` their order, `S.most` how many ran at once. Round 1's first build waits for `S.open()`. */
function seat({ fed = false, hang = false } = {}) {
  const S = { built: [], now: 0, most: 0 };
  const round = { ...unwritten, get: () => null, lockSettlement: () => ({ state: 'ACCEPTED', txid: TX }), lockSettlementMoves: () => ({ txid: TX, claims: [`${'bb'.repeat(32)}:0`], payouts: 1 }),
    settlementSummary: () => null, putSettlementSummary: () => {},
    ...(fed ? { fedLockSettlementsOf: () => [{ federation: 'f1', state: 'ACCEPTED', txid: TX }] } : {}) };
  const s = new LockSettlement(round, { curve, random: () => new Uint8Array(32), dkg: {}, port: { settle: async () => ({}) } });
  const gate = new Promise((ok) => { S.open = ok; });
  const run = async (name) => { S.built.push(name); S.now++; S.most = Math.max(S.most, S.now); if (S.built.length === 1) await gate; if (hang) await new Promise(() => {}); S.now--; };
  const paid = () => ({ kind: 'qualifier', payoutPk: new Uint8Array(33).fill(2), msat: 900n, feeMsat: 0n });
  // one answer for both asks of a plan: a round's own (plan) and a round that takes any federation (split)
  s.planOf = async (rid) => { await run(rid[31]); return { ok: true, split: { settlements: [{ federation: 'f1', payouts: [paid()] }] },
    plan: { claims: [{ kind: 'stake', amountMsat: 1000n, outpoint: { txid: new Uint8Array(32).fill(0xbb), outIdx: 0n } }], payouts: [paid()], poolMsat: 1000n, inputFeesMsat: 0n, paidMsat: 900n } }; };
  s.message = async (rid) => { await run(`tx${rid[31]}`); return { ok: true }; };
  return Object.assign(S, { s });
}
const started = async (S) => { while (!S.built.length) await new Promise((r) => setImmediate(r)); };

test('askers take turns: one asker\'s many do not stand before another\'s one', async () => {
  const a = seat(), all = [1, 2, 3].map((i) => a.s.summaryOf(ridOf(i), { who: 'many' })), one = a.s.summaryOf(ridOf(4), { who: 'one' });
  await started(a); a.open(); await Promise.all([...all, one]);
  assert.deepEqual(a.built, [1, 4, 2, 3]); assert.equal(a.most, 1);
});
test('a round asked by itself, then a transaction a seat asks to see, then a list', async () => {
  const a = seat(), list = [1, 2].map((i) => a.s.summaryOf(ridOf(i), { later: true, who: 'l' })), seatAsk = a.s.rebuilt(ridOf(3), { who: 'p' }), own = a.s.summaryOf(ridOf(4), { who: 'c' });
  await started(a); a.open(); await Promise.all([...list, seatAsk, own]);
  assert.deepEqual(a.built, [4, 'tx3', 1, 2]); assert.equal(a.most, 1);
});
test('a round that takes any federation is built in the same queue, once, and needs no second build', async () => {
  const a = seat({ fed: true });
  assert.equal(a.s.fedBuildNeeded(ridOf(1)), true);
  const both = [a.s.fedSummary(ridOf(1), { moved: true, who: 'a' }), a.s.fedSummary(ridOf(1), { moved: true, who: 'b' })], other = a.s.summaryOf(ridOf(2), { who: 'c' });
  assert.equal(a.s.fedBuildNeeded(ridOf(1)), false, 'one is under way');
  await started(a); a.open(); const [x, y] = await Promise.all([...both, other]);
  assert.deepEqual(a.built.sort(), [1, 2]); assert.equal(a.most, 1);
  assert.equal(x[0].moved.payouts[0].msat, '900'); assert.deepEqual(x, y); assert.equal(a.s.fedBuildNeeded(ridOf(1)), false);
});
test('a build of a round that takes any federation that runs over is remembered', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); const a = seat({ fed: true, hang: true });
  a.s.fedSummary(ridOf(1), { moved: true, who: 'a' }); await started(a); a.open(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(SUMMARY_BUILD_MS); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(a.s.fedBuildNeeded(ridOf(1)), false); const again = await a.s.fedSummary(ridOf(1), { moved: true }); assert.equal(again[0].moved, undefined); assert.equal(a.built.length, 1);
});

test('an asker who joins a build another asker queued has it in his own turns', async () => {
  const a = seat(), many = Array.from({ length: 30 }, (_, i) => a.s.summaryOf(ridOf(i + 1), { who: 'many' })), one = a.s.summaryOf(ridOf(30), { who: 'one' });
  await started(a); a.open(); await Promise.all([...many, one]);
  assert.ok(a.built.indexOf(30) <= 2, `built at place ${a.built.indexOf(30)}`); assert.equal(a.built.length, 30);
});
test('a stranger\'s thirty, a transaction a seat asks to see and a list: a player\'s own round is at most the third build', async () => {
  const a = seat(), stranger = Array.from({ length: 30 }, (_, i) => a.s.summaryOf(ridOf(i + 1), { who: 's' })), seatAsk = a.s.rebuilt(ridOf(40), { who: 'p' }),
    list = a.s.summaryOf(ridOf(41), { later: true, who: 'l' }), own = a.s.summaryOf(ridOf(42), { who: 'player' });
  await started(a); a.open(); await Promise.all([...stranger, seatAsk, list, own]);
  assert.ok(a.built.indexOf(42) <= 2, `built at place ${a.built.indexOf(42)}`);
  assert.equal(a.built.indexOf(41), 10, 'a waiting list is let through after ten ahead of it'); assert.equal(a.built.length, 33);
});
test('what a round moved needs no build where it is at hand, and a plan built for another transaction does not put it away', async () => {
  const a = seat(), moves = { txid: TX, claims: [`${'bb'.repeat(32)}:0`], payouts: 1 }, rid = ridOf(5);
  a.s.round.lockSettlementMoves = () => moves; a.s.round.lockSettlement = () => ({ state: 'SUBMITTING', txid: TX });
  a.s.built.set(Buffer.from(rid).toString('hex'), { ok: true, txid: 'cc'.repeat(32), plan: { claims: [], payouts: [] } });
  assert.equal(a.s.summaryBuildNeeded(rid), true);
  const asks = a.s.summaryOf(rid); await started(a); a.open(); await asks; await a.s.summaryOf(rid); await a.s.summaryOf(rid);
  assert.equal(a.built.length, 1); assert.equal(a.s.summaryBuildNeeded(rid), false);
});
