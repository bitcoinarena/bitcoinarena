// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLOSED ROUND LEAVES THE CLOSE PASS (kanban #6022, #5976; measured on a live seat: 8 FORFEIT rounds closed 23 h to 2.3 days earlier,
// the close logic run again for each of them every minute). §13C rules such an entry VOID by the clock, and a seat that looks after the
// re-run window's grace writes nothing: the watch read it as a run still short of its posting and ran the whole close logic on every pass.
// Its peers are still asked for their re-runs once on every pass, so a seat that could not reach one takes its agreed re-run later.
// THE CLOSE RUNS AGAIN when a run it left open reads otherwise, whoever moved it and whenever; when it threw or could not decide yet; and, called
// for by nothing, 30 minutes after it last ran.
// Two files, so that each ends well inside the 180 s a test file gets: the other cases are in close-runs-again.test.js,
// what both use in close-leaves-pass-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Verifier } from '../src/verify.js';
import { resultFinality } from '../src/finality.js';
import { wait } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lines, money, asked, inPass, answers, unreachable, nothing, until, forfeitReopened, askOrder, stateAt, ruledHereUnwritten, nextPasses, passesCloseNothing, rerunsBy, answerToFinal, postLate, closesOf } from './close-leaves-pass-fixture.js';

test('a FORFEIT round past its re-run window is closed at a start, and not again on later passes', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  const [mine] = w.a.round.results(w.rid, w.eids[0]);
  assert.equal(decodePlayerResult(splitSignedResult(mine.bytes).body).outcome, 'FORFEIT');
  assert.ok(ruledHereUnwritten(w), 'the seat reads §13C\'s VOID and wrote none');
  await passesCloseNothing(w);
  await w.restartA();
  assert.ok(ruledHereUnwritten(w), 'and the next start reads it the same way');
  await passesCloseNothing(w);
});

test('a peer it cannot reach is asked on every pass, and its agreed re-run, taken later, closes the round again', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  answers.set(`${w.peer}/reruns`, unreachable);
  await passesCloseNothing(w);
  const last = w.a.stakes();
  const signed = rerunsBy(w, w.seats, w.eids[0]);
  answers.set(`${w.peer}/reruns`, () => new Response(signed));
  assert.ok(await until(() => stateAt(w) === 'PROVISIONALLY_FINAL'), resultFinality(w.a.round, w.rid, w.eids[0]).why);
  assert.ok(await until(() => w.a.stakes() !== last), 'the close logic ran on the run it took');
});

test('a ruled run whose postings arrived late, beside a quiet one, is asked on every pass and closed on the re-run it takes', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  const [late] = w.eids;
  postLate(w, late);
  assert.ok(ruledHereUnwritten(w));
  assert.equal(resultFinality(w.a.round, w.rid, late).published, true);
  await passesCloseNothing(w);
  const last = w.a.stakes();
  const signed = rerunsBy(w, w.seats.slice(1), late);
  answers.set(w.at('reruns', late), () => new Response(signed));
  assert.ok(await until(() => stateAt(w) === 'PROVISIONALLY_FINAL', 5000), resultFinality(w.a.round, w.rid, late).why);
  assert.ok(await until(() => w.a.stakes() !== last, 5000), 'the close logic ran on the run it took');
});

test('an agreed re-run that goes straight to FINAL, its signatures in the same call, settles that pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true, late: true });
  answers.set(`${w.peer}/reruns`, unreachable);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  assert.equal(resultFinality(w.a.round, w.rid, w.eids[0]).askFinalOn, undefined, 'no run to ask FINAL signatures for before the re-runs');
  answerToFinal(w, w.eids[0]);
  const settled = () => lines.some((l) => l.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`) && l.includes('live=FINAL settle=final'));
  assert.ok(await until(() => stateAt(w) === 'FINAL'), resultFinality(w.a.round, w.rid, w.eids[0]).why);
  assert.ok(await until(settled, 5000), 'the close logic ran on the FINAL run');
});

test('§13C\'s outcome written by that call runs the close', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  const last = w.a.stakes();
  // as a pass reads it that crossed the re-run deadline after its close: VOID, unwritten, the round still waiting on it
  const graceAt = Number(windowsOf(w.c).rerunDeadlineMs) + 1000;
  w.a.round.now = () => graceAt;
  assert.ok(await until(() => w.a.round.noQuorum(w.eids[0])), 'the pass wrote the outcome');
  assert.ok(await until(() => w.a.stakes() !== last, 5000), 'the close logic ran on it');
});

test('a ruled entry beside one still waiting is asked for once per pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2 });
  const [ruledEid, waitingEid] = w.eids;
  const signed = rerunsBy(w, w.seats, waitingEid);
  answers.set(w.at('reruns', waitingEid), () => new Response(signed));
  answers.set(w.at('reruns', ruledEid), unreachable);
  assert.ok(await until(() => stateAt(w, waitingEid) === 'PROVISIONALLY_FINAL'), resultFinality(w.a.round, w.rid, waitingEid).why);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  assert.deepEqual(await nextPasses(w, 3), Array(3).fill({ reruns: 1, postings: 1 }));
});

test('a shutdown while a ruled run is asked: that pass reads the closed store no more', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await wait(1500);
  const rejected = [];
  const note = (e) => rejected.push(e.message);
  process.on('unhandledRejection', note);
  t.after(() => process.off('unhandledRejection', note));
  const asking = Promise.withResolvers();
  const answer = Promise.withResolvers();
  answers.set(w.at('reruns', w.eids[0]), () => { asking.resolve(); return answer.promise; });
  await asking.promise;
  const store = w.a.round.db;
  await w.a.close();
  store.close();
  answer.resolve(nothing());
  await wait(500);
  assert.deepEqual(rejected, []);
});

test('a shutdown between two ruled runs asks for no other', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2 });
  await wait(1500);
  const [first, second] = await askOrder(w);
  const realImmediate = globalThis.setImmediate;
  t.after(() => { globalThis.setImmediate = realImmediate; });
  let stoppedIn;
  // the pass's next breather after its first ask: the shutdown begins while it waits there
  answers.set(w.at('reruns', first), () => {
    const pass = inPass.getStore();
    if (stoppedIn === undefined) globalThis.setImmediate = (fn, ...rest) => {
      if (inPass.getStore() === pass) { globalThis.setImmediate = realImmediate; stoppedIn = pass; w.a.close(); }
      return realImmediate(fn, ...rest);
    };
    return nothing();
  });
  assert.ok(await until(() => stoppedIn !== undefined, 5000), 'the shutdown began between the two');
  await wait(500);
  assert.equal(asked.filter((q) => q.pass === stoppedIn && q.url === w.at('reruns', second)).length, 0);
});

test('a close that waits for a no-quorum decision runs until it is written', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  const real = Verifier.prototype.settleRound;
  t.after(() => { Verifier.prototype.settleRound = real; });
  Verifier.prototype.settleRound = async () => ({ replayed: [{ entryId: w.eids[0], stored: false, noQuorumPending: true }], gathered: [] });
  await w.restartA();
  let last = w.a.stakes();
  assert.match((await last).why, /still to decide/);
  for (let i = 0; i < 2; i++) {
    assert.ok(await until(() => w.a.stakes() !== last, 5000), 'it ran again');
    last = w.a.stakes();
  }
  w.a.round.putNoQuorum({ entryId: w.eids[0], roundId: w.rid, outcome: 'FORFEIT', why: 'equivocation' });
  assert.ok(await until(() => closesOf(w) && money.at(-1).text.includes('live=FORFEIT settle=final'), 5000), 'the close took the decision');
});

test('a round with nothing new is closed once, 30 minutes after its last close', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await passesCloseNothing(w);
  const had = closesOf(w);
  skipTo(testNow() + 30 * 60000);
  assert.ok(await until(() => closesOf(w) > had, 5000), 'the close logic ran');
  await passesCloseNothing(w);
  assert.equal(closesOf(w), had + 1);
});
