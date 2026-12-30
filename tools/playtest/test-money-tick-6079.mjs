// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6079: a run whose money is not in yet is PENDING-MONEY, not green and not red, and a later tick decides it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verdictOf, summaryOf, afterRun, moneyInto, moneyStep, CFG } from './daily.mjs';
import { lockLine, sampleOf, settleMoney, askSeats, checkMoney } from './money-read.mjs';
import { GREEN, PENDING } from './money.mjs';

const R = 'ab'.repeat(32), E = '12'.repeat(32), H = 3600000;
const facts = { game: 'nextblock', players: [{ tag: 'A', round: R, entry: E, outcome: 'FAILED', final: true, finality: 'FINAL', locks: [{ netMsat: 90000, feeMsat: 10000 }], beforeSat: 3000, stakedSat: 2900, afterSat: 2900 }],
  settlements: { [R]: { accepted: true, seats: 14, stakesMsat: [], paidMsat: [] } } };
const item = { id: 'nextblock-paid-abababab', name: 'nextblock-paid', sinceMs: 0, facts };
const step = { name: 'nextblock-paid', ok: false, pending: true, step: 'money', why: 'PENDING-MONEY: x', round: R, pendingMoney: item };

test('a pending step is not green, not red, and named with its round; what the later look needs stays out of the summary', () => {
  assert.equal(verdictOf(`#5112 STEP ${JSON.stringify(step)}`, 1).pending, true);
  const s = summaryOf({ atMs: 1, trigger: 'cycle', steps: [{ name: 'rps-paid', ok: true }, step] });
  assert.deepEqual([s.ok, s.failed, s.pending], [false, [], [{ name: 'nextblock-paid', round: R, why: step.why }]]);
  assert.equal(s.steps[1].pendingMoney, undefined);
  assert.deepEqual(afterRun({}, { names: null, atMs: 1, endMs: 2, steps: [step] }).red, [], 'not run again for it');
});
test('the later verdict goes into its run\'s summary; a red one also into a newer run\'s', () => {
  // kanban #7007: the later green is a PASS only over the step's own evidence of a driven, signed run
  const driven = { ...step, played: { ticks: 900, over: 'run over', got: { ok: true, final: true, outcome: 'FAILED' }, steer: { moved: true } }, steer: { seats: Array.from({ length: 5 }, (_, i) => `seat${i} gas 9/9 samples 1`) } };
  const green = { ok: true, why: 'w', money: { state: GREEN, players: [{ tag: 'A', beforeSat: 3000, afterSat: 2990 }] } };
  const last = summaryOf({ atMs: 1, trigger: 'cycle', steps: [driven] });
  const after = moneyInto(last, item, green);
  assert.deepEqual([after.ok, after.steps[0].word], [true, 'PLAYED']);
  assert.equal(moneyInto(summaryOf({ atMs: 1, trigger: 'cycle', steps: [step] }), item, green).ok, false, 'money alone is no PASS');
  const red = moneyInto(last, item, { ok: false, why: 'overdue' }); assert.deepEqual([red.ok, red.pending, red.failed.map((x) => [x.name, x.step, x.why])], [false, undefined, [['nextblock-paid', 'money', 'overdue']]]);
  const newer = summaryOf({ atMs: 9, trigger: 'cycle', steps: [{ name: 'nextblock-paid', ok: true, round: 'ff' }] });
  assert.equal(moneyInto(newer, item, { ok: true, why: 'w' }), null);
  assert.deepEqual(moneyInto(newer, item, { ok: false, why: 'overdue' }).failed.map((x) => x.round), [R]);
});
test('the wallet is opened when a browser may run, at most every 20 min; overdue is said only after a look', () => {
  const at = (nowMs, browser, o = {}) => moneyStep({ ...item, ...o }, facts, { nowMs, browser, cfg: CFG });
  assert.equal(at(H, true).act, 'open');
  assert.equal(at(H, false).act, 'wait');
  assert.equal(at(H, true, { triedMs: H - 60000 }).act, 'wait');
  assert.equal(at(4 * H, false).act, 'wait', 'nobody looked yet');
  assert.equal(at(4 * H, false, { openedMs: 3 * H }).verdict.state, 'RED');
  assert.equal(at(13 * H, false).verdict.state, 'RED', 'no look worked for 12 h');
  assert.equal(moneyStep(item, { ...facts, settlements: {} }, { nowMs: 4 * H, browser: true }).verdict.state, 'RED', 'the seats never settled');
});
test('the page\'s own lines and balance are read as they are', () => {
  assert.deepEqual(lockLine('[arena] stake lock: the player wallet holds 3000000 msat; locking 90000 msat (and 10000 msat of node fee after it) from it'), { lock: { netMsat: 90000, feeMsat: 10000 } });
  assert.deepEqual(lockLine('[arena] stake locked at b783c7da5d87605d:0 (submitted; the guardians accept it)'), { locked: true });
  assert.equal(lockLine('stake lock: the player wallet is open'), null);
  assert.equal(sampleOf({ sats: 3000, last: 5 }, 1), null, 'the balance remembered from the last visit');
  assert.deepEqual(sampleOf({ sats: 3000, arriving: 0, merging: 0, moving: 0 }, 1), { atMs: 1, sats: 3000, coming: 0 });
  assert.equal(sampleOf({ sats: 3000, arriving: 90 }, 1).coming, 90);
  assert.equal(sampleOf({ sats: 0, pocketMain: null }, 1).coming, 1, 'the main wallet not read yet');
});

const J = (o) => ({ ok: true, json: async () => o });
const seats = Array.from({ length: 7 }, (_, i) => `https://s${i}.example`);
const seatsSay = (finality, state) => async (u) => J(/lock-settlement/.test(u) ? { state, txid: 't', moved: { claims: [{ kind: 'fee', msat: '10000' }], payouts: [] } } : { finality });
const money = () => ({ samples: [{ atMs: 1, sats: 3000, coming: 0 }, { atMs: 10, sats: 2900, coming: 0 }], locks: [{ atMs: 5, netMsat: 90000, feeMsat: 10000 }], stop() {} });
const live = (M) => async () => ({ game: 'nextblock', players: [{ tag: 'A', P: { money: M }, round: R, entry: E, outcome: 'FAILED', final: true }] });

test('the money is waited for; the step\'s time over: PENDING-MONEY', async () => {
  const M = money(); let n = 0;
  const fetchFn = async (u) => { if (/lock-settlement/.test(u) && ++n > 7) M.samples.push({ atMs: Date.now() + 1000, sats: 2990, coming: 0 }); return seatsSay('FINAL', 'ACCEPTED')(u); };
  const ok = await settleMoney({ facts: live(M), endMs: 20, untilMs: Date.now() + 5000, everyMs: 5, log: () => {}, opts: { seats, fetchFn } });
  assert.equal(ok.verdict.state, GREEN, ok.verdict.why);
  const late = await settleMoney({ facts: live(money()), endMs: 20, untilMs: Date.now() + 30, everyMs: 5, log: () => {}, opts: { seats, fetchFn: seatsSay('PROVISIONALLY_FINAL', 'NONE') } });
  assert.equal(late.verdict.state, PENDING); assert.match(late.verdict.why, /round abababab entry 12121212/);
});
test('an error in the money check is no pass', async () => {
  const verdict = { ok: true };
  await assert.rejects(checkMoney({ verdict, name: 'x', log: () => {}, facts: async () => { throw new Error('page closed'); } }));
  assert.equal(verdict.ok, false);
});
test('Up or Down: the attested side counts only as final and from 5 seats', async () => {
  const ask = (final, n) => askSeats({ game: 'updown', players: [{ round: R }] }, { seats, fetchFn: async (u) => J(/outcome/.test(u) && Number(/s(\d)/.exec(u)[1]) < n ? { label: 'Down', final } : {}) });
  assert.equal((await ask(true, 5)).attested, 'Down'); assert.equal((await ask(true, 4)).attested, null); assert.equal((await ask(false, 7)).attested, null);
});
