// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7007: can a line say PLAYED or PAID when it was not? The judging, pure: judge.mjs, the canary's rule, the watcher's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, judged, lineOf, wordOf, reloadWhy, dayVerdict, reportState, PAID, PLAYED, LOAD } from './judge.mjs';
import { canaryPlayed } from '../../packages/arena-node/tools/canary/canary-judge.mjs';
import { playStepWords, playSilence } from '../../packages/arena-node/tools/health-watcher-playable.mjs';

const wallets = (a, b) => ({ state: 'GREEN', why: 'w', players: [{ tag: 'A', beforeSat: 3000, afterSat: a }, ...(b === undefined ? [] : [{ tag: 'B', beforeSat: 3000, afterSat: b }])] });
const rps = { ok: true, result: 'A: Result signed by 7 nodes: FAILED | B: Result signed by 7 nodes: DELIVERED', money: wallets(2900, 3080), moved: { A: true, B: true } };
const got = { ok: true, final: true, outcome: 'DELIVERED' };
const drove = { seats: Array.from({ length: 7 }, (_, i) => `seat${i + 1} gas 700/900 samples 3`) };
const nb = { ok: true, played: { ticks: 900, over: 'run over (DELIVERED)', got, steer: { moved: true, end: 'DELIVERED' } }, steer: drove, money: wallets(3080) };
const opr = { ok: true, facts: { entered: true, signed: true, minScore: 10, played: { keys: 40, ticks: 4000, score: 300, outcome: 'DELIVERED' } } };
const ran = (more) => ({ ...opr, facts: { ...opr.facts, played: { ...opr.facts.played, ...more } } });

test('the three words: paid only when a wallet rose on a green money verdict', () => {
  assert.equal(wordOf('rps-paid', rps), PAID);
  assert.equal(wordOf('nextblock-paid', nb), PAID);
  assert.equal(wordOf('nextblock-paid', { ...nb, money: wallets(2990) }), PLAYED, 'alone: his stake came back less the fee, nobody was paid');
  assert.equal(wordOf('rps-paid', { ...rps, money: { ...rps.money, state: 'PENDING-MONEY' } }), PLAYED, 'money on its way is not paid');
  assert.equal(wordOf('opr-free', opr), PLAYED, 'a free day is never paid');
});
test('a client that only loaded is LOAD ONLY and no PASS, whatever the step said', () => {
  for (const name of ['rps-paid', 'rps-reload', 'updown-paid', 'nextblock-paid', 'opr-free']) {
    const j = judge(name, { ok: true, result: 'client loaded: Reading' });
    assert.deepEqual([j.verdict, j.word], ['FAIL', LOAD], name);
    assert.match(j.why, /less was done/);
  }
});
test('each missing part keeps PLAYED away', () => {
  assert.equal(wordOf('nextblock-paid', { ...nb, played: { ...nb.played, ticks: 0 } }), LOAD, 'never drove');
  assert.equal(wordOf('nextblock-paid', { ...nb, played: { ...nb.played, got: { ...got, final: false } } }), LOAD, 'not signed by enough');
  assert.equal(wordOf('nextblock-paid', { ...nb, money: undefined }), LOAD, 'no stake seen');
  assert.equal(wordOf('rps-paid', { ...rps, result: 'A: Result signed by 7 nodes: FAILED | B: -', money: { state: 'PENDING-MONEY' } }), LOAD, 'one side only');
  assert.equal(wordOf('updown-paid', { ok: true, result: 'You won', money: { state: 'RED', why: 'x' } }), LOAD, 'the page\'s word is no signature');
  assert.equal(wordOf('opr-free', { ...opr, facts: { ...opr.facts, signed: false } }), LOAD);
  assert.equal(wordOf('opr-free', ran({ score: 10 })), LOAD, 'not above the least score');
  assert.equal(wordOf('opr-free', ran({ ticks: 1 })), LOAD, 'ended at once');
  assert.equal(wordOf('opr-free', ran({ keys: 0 })), LOAD, 'no key reached the game');
  assert.equal(wordOf('opr-free', ran({ outcome: 'STOPPED' })), LOAD, 'neither delivered nor failed');
  assert.equal(wordOf('nextblock-paid', { ...nb, played: { ...nb.played, steer: undefined } }), LOAD, 'keys pressed blindly, nobody saw it drive');
  assert.equal(wordOf('nextblock-paid', { ...nb, played: { ...nb.played, steer: { moved: false, end: 'MISSED' } } }), LOAD, 'the truck stood at its door');
  assert.equal(wordOf('nextblock-paid', { ...nb, steer: { seats: drove.seats.map((x) => x.replace('gas 700', 'gas 0')) } }), LOAD, 'no throttle at the seats');
  assert.equal(wordOf('rps-paid', { ...rps, moved: { A: true, B: false } }), LOAD, 'one never chose');
});
test('VOID, FORFEIT and a missing result are red', () => {
  for (const bad of [{ ...rps, result: 'A: Result signed by 7 nodes: VOID | B: Result signed by 7 nodes: VOID' }, { ...nb, played: { ...nb.played, got: { ...got, outcome: 'FORFEIT' } } },
    { ok: true, result: 'lobby: Round called off', money: wallets(3000) }, { ok: false, money: { state: 'RED', why: 'the seats hold A\'s result FORFEIT, not FINAL' } }]) {
    const j = judge('rps-paid', bad); assert.equal(j.verdict, 'FAIL'); assert.match(j.why, /VOID|FORFEIT|called off/);
  }
  assert.equal(judge('rps-paid', { ok: true, money: { state: 'PENDING-MONEY' } }).verdict, 'FAIL', 'ok with no result anywhere');
  assert.match(judge('rps-paid', { ...rps, result: 'A: Result signed by 7 nodes: void | B: Result signed by 7 nodes: void' }).why, /VOID/, 'the page writes it small');
  assert.equal(wordOf('rps-paid', { ...rps, result: 'A: Result signed by 7 nodes: failed | B: Result signed by 7 nodes: delivered', money: { state: 'PENDING-MONEY' } }), PLAYED);
  assert.equal(judge('rps-paid', { ...rps, ok: false, why: 'x' }).verdict, 'FAIL', 'a step\'s own red stays');
  assert.equal(judge('rps-paid', { ...rps, money: { ...rps.money, why: 'VOID for both is red' } }).verdict, 'PASS', 'a green verdict\'s own words name the other case');
});
test('rps-reload: the same entry after the reload, or red', () => {
  const at = { atMs: 1000, closeMs: 2000 }, v = { ...rps, reload: { ...at, entryBefore: 'aa', entryAfter: 'aa' } };
  assert.equal(judge('rps-reload', v).verdict, 'PASS');
  for (const reload of [undefined, { ...at, entryBefore: null, entryAfter: null }, { ...at, entryBefore: 'aa', entryAfter: null }, { ...at, entryBefore: 'aa', entryAfter: 'bb' },
    { ...v.reload, atMs: 2000 }, { ...v.reload, closeMs: null }]) assert.equal(judge('rps-reload', { ...rps, reload }).verdict, 'FAIL');
  // the money still on its way does not put the reload off: without one the line is red at once
  assert.equal(judge('rps-reload', { ...rps, ok: false, pending: true, money: { state: 'PENDING-MONEY' } }).verdict, 'FAIL');
  assert.equal(judge('rps-reload', { ...v, ok: false, pending: true, money: { state: 'PENDING-MONEY' } }).verdict, 'PENDING');
  assert.equal(reloadWhy('rps-paid', rps), null);
});
test('a judged step is ok only as a PASS, pending only while nothing is wrong, and its line ends in a word', () => {
  const p = judged('opr-free', { ok: false, pending: true, why: 'signed after the day', facts: { ...opr.facts, signed: false }, pendingDay: { id: 'x' } });
  assert.deepEqual([p.ok, p.pending, p.word, p.pendingDay.id], [false, true, LOAD, 'x']);
  const f = judged('rps-paid', { ok: true, pending: true, pendingMoney: {}, result: 'VOID' });
  assert.deepEqual([f.ok, f.pending, f.pendingMoney], [false, undefined, undefined]);
  assert.equal(lineOf({ name: 'rps-paid', ...judged('rps-paid', rps) }), 'rps-paid: PASS PLAYED AND PAID');
  assert.match(lineOf({ name: 'opr-free', ...judged('opr-free', { ok: true, result: 'client loaded' }) }), /^opr-free: FAIL LOAD ONLY - /);
});
test('the day run: green only signed and alike on five final boards', () => {
  const item = { entry: 'e1', score: 300, outcome: 'DELIVERED', dayEndMs: 1000 }, row = { entryId: 'e1', score: 300, outcome: 'DELIVERED', signed: true };
  const boards = (n, r = row, final = true) => [...Array(n).fill({ final, runs: [r] }), ...Array(7 - n).fill(null)];
  const at = (b, nowMs = 1001) => dayVerdict(item, b, { nowMs, maxMs: 100 }).state;
  assert.equal(at(boards(5)), 'GREEN');
  assert.equal(at(boards(4)), 'PENDING');
  assert.equal(at(boards(7, row, false)), 'PENDING', 'a board that is not final signs nothing');
  assert.equal(at(boards(7, { ...row, signed: false })), 'PENDING');
  assert.equal(at(boards(5, { ...row, score: 0 })), 'RED');
  assert.equal(at(boards(4), 2000), 'RED', 'never signed');
});
test('a report silent for an hour is stopped', () => {
  assert.equal(reportState({ state: 'running', runAt: 0, updatedAt: 1000 }, 1000 + 3600000), 'running');
  assert.equal(reportState({ state: 'running', runAt: 0, updatedAt: 1000 }, 1001 + 3600000), 'stopped');
  assert.equal(reportState({ state: 'pass', runAt: 0 }, 1e9), 'pass');
});
test('the canary: a FORFEIT is not played', () => {
  assert.equal(canaryPlayed({ pay: 'payout A FORFEIT' }).played, false);
  assert.equal(canaryPlayed({ signed: { word: 'WON' }, pay: 'payout B FORFEIT' }).played, false);
  assert.equal(canaryPlayed({ signed: { word: 'WON' }, isVoid: true }).played, false);
  assert.equal(canaryPlayed({ pay: 'payout A DELIVERED' }).played, true);
  assert.equal(canaryPlayed({}).word, 'LOAD ONLY');
});
test('the watcher never says PASS without its word', () => {
  assert.equal(playStepWords({ name: 'rps-paid', ok: true, word: PLAYED }), 'rps-paid PASS PLAYED');
  assert.doesNotMatch(playStepWords({ name: 'rps-paid', ok: true }), /PASS/);
  assert.equal(playSilence({ writtenMs: 5000, atMs: '1' }, 5000 + 3600001).stopped, true);
  assert.equal(playSilence({ endMs: '5000', atMs: '1' }, 5000 + 3600001).stopped, false, 'an older kit writes only at a run\'s end');
  const day = 27 * 3600000, held = playSilence({ writtenMs: day, endMs: '1', atMs: '1' }, day);
  assert.deepEqual([held.stopped, held.stale], [false, true], 'a test that only ticks has not run');
});
test('#7007 a start that got no further for the network is NOT PLAYED, not FAIL; after an entry it stays a red', () => {
  const why = 'pick a seated round: no seat answered its rounds list: https://seat1.example/rounds: fetch failed';
  assert.match(lineOf({ name: 'rps-paid', ...judged('rps-paid', { ok: false, step: 'pick a seated round', why }) }), /^rps-paid: NOT PLAYED: line of the test machine - pick a seated round/);
  for (const v of [{ ok: false, step: 'play', why }, { ok: false, step: 'pick a seated round', why, money: { state: 'RED', why: 'x', players: [] } }, { ok: false, step: 'pick a seated round', why: 'no open round in the list' }]) assert.match(lineOf({ name: 'rps-paid', ...judged('rps-paid', v) }), /^rps-paid: FAIL LOAD ONLY - /);
});
test('#7007 the lists are asked again for a while before the start is given up', async () => {
  const { roundsFrom } = await import('./views.mjs');
  let n = 0;
  const fetchFn = async () => { if (++n < 3) throw new Error('fetch failed'); return { ok: true, status: 200, text: async () => '{"rounds":[]}' }; };
  assert.deepEqual((await roundsFrom(['u'], { fetchFn, retryMs: 2000, pauseMs: 5 })).d, { rounds: [] });
  n = -100;
  await assert.rejects(roundsFrom(['u'], { fetchFn, retryMs: 30, pauseMs: 5 }), /no seat answered its rounds list/);
  n = 0;
  await assert.rejects(roundsFrom(['u'], { fetchFn }), /fetch failed/);
  assert.equal(n, 1);
});
