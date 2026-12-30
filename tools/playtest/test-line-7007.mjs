// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The line gate of the timed play test (kanban #7007).
import test from 'node:test'; import assert from 'node:assert/strict';
import { counted, waitClean, cutsOf, lineJudged, NOT_JUDGED } from './line-watch.mjs';
import { lineOf } from './judge.mjs';
import { summaryOf, inOrder, needsS, forBoard } from './daily.mjs';

const mac = (r) => `60 packets transmitted, ${r} packets received, x% packet loss`;
test('#7007 a clean minute: one lost ping is clean, two are not, and it is asked again', async () => {
  assert.deepEqual(counted(mac(59)), [60, 59]); assert.deepEqual(counted('60 packets transmitted, 60 received, 0% packet loss'), [60, 60]); assert.equal(counted('x'), null);
  const said = [mac(58), '', mac(59)];
  assert.equal(await waitClean('h', { ping: async () => said.shift(), pauseMs: 1 }), true); assert.equal(said.length, 0);
  let t = 0; assert.equal(await waitClean('h', { ping: async () => mac(50), pauseMs: 1, maxMs: 100, now: () => (t += 60) }), false);
});
test('#7007 a cut is a gap of five seconds between replies, the ends counted', () => {
  assert.deepEqual(cutsOf([1000, 2000, 3000], 0, 4000), []);
  assert.deepEqual(cutsOf([1000, 9000], 0, 10000), [{ fromMs: 1000, toMs: 9000 }]);
  assert.deepEqual(cutsOf([], 0, 6000), [{ fromMs: 0, toMs: 6000 }]);
});
test('#7007 a red of a cut run is not judged and not failed; a pass and a wrong payout stay as they are', () => {
  const cut = [{ fromMs: Date.parse('2026-12-23T20:01:27Z'), toMs: Date.parse('2026-12-23T20:02:02Z') }];
  const red = { name: 'nextblock-paid', ok: false, step: 'play', why: 'FORFEIT', word: 'LOAD ONLY' };
  const v = lineJudged(red, cut);
  assert.equal(v.notJudged, true); assert.equal(v.word, NOT_JUDGED);
  assert.match(lineOf(v), /^nextblock-paid: NOT JUDGED: line of the test machine - the line was cut 20:01:27 to 20:02:02Z/);
  assert.equal(lineJudged(red, []), red);
  const pass = { ...red, ok: true }; assert.equal(lineJudged(pass, cut), pass);
  const money = { ...red, money: { state: 'RED' } }; assert.equal(lineJudged(money, cut), money);
  const sum = summaryOf({ atMs: 1, trigger: 'x', steps: [v, { name: 'opr-free', ok: true }] });
  assert.deepEqual(sum.failed, []); assert.equal(sum.ok, true); assert.deepEqual(sum.notJudged.map((s) => s.name), ['nextblock-paid']);
  assert.equal(summaryOf({ atMs: 1, trigger: 'x', steps: [v, red] }).ok, false);
});
test('#7007 a round with a last end: the order said, and what each line needs to its payout', () => {
  const steps = [['rps-paid'], ['rps-reload'], ['updown-paid'], ['opr-free']];
  assert.deepEqual(inOrder(steps, 'updown-paid,opr-free').map((x) => x[0]), ['updown-paid', 'opr-free', 'rps-paid', 'rps-reload']);
  assert.equal(inOrder(steps, ''), steps);
  assert.equal(needsS('updown-paid', 500000), 1220); assert.equal(needsS('updown-paid', 100000), 1720); assert.equal(needsS('updown-paid', null), 1620); assert.equal(needsS('opr-free'), 240); assert.equal(needsS('nextblock-paid'), 960);
});
test('#7007 the board takes no "pending": a pending line waits and says so, a red stays red', () => {
  const run = (state, b) => forBoard({ state, games: [{ name: 'rps-paid', status: 'pass' }, { name: 'nextblock-paid', status: b }, { name: 'opr-free', status: 'pending', why: 'LOAD ONLY - played' }] });
  const only = run('pending', 'pass');
  assert.equal(only.state, 'idle'); assert.equal(only.why, 'PENDING: opr-free'); assert.deepEqual(only.games.map((g) => g.status), ['pass', 'pass', 'waiting']); assert.match(only.games[2].why, /^PENDING: LOAD ONLY/);
  const red = run('fail', 'fail');
  assert.equal(red.state, 'fail'); assert.equal(red.games[1].status, 'fail'); assert.match(red.why, /PENDING beside the red: opr-free/);
  assert.equal(run('pending', 'fail').state, 'fail');
  for (const x of [only, red]) { assert.ok(['idle', 'running', 'pass', 'fail', 'skipped'].includes(x.state)); assert.ok(x.games.every((g) => ['waiting', 'running', 'pass', 'fail', 'skipped'].includes(g.status))); }
});
