// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLOSE RUNS AGAIN for a run that moved (kanban #6022): the other cases of close-leaves-pass.test.js, which states the rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';

import { resultFinality } from '../src/finality.js';
import { wait, object } from './window-fixture.js';
import { seven, win, stateOf, signRun, results, rerunsIn } from './no-quorum-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { decodePlayerResult, splitSignedResult, resultId, encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';
import { decodeRerunResult, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { decodeFinalSig, splitSignedFinalSig } from '../../arena-protocol/src/final-sig.js';
import { encodeTranscriptPosting, transcriptPostingId, joinSignedPosting } from '../../arena-protocol/src/posting.js';
import { NO_QUORUM_FINAL_GRACE_MS } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { once, money, asked, inPass, passes, answers, nothing, until, forfeitReopened, finalSigBy, pushFinal, paidFinal, askOrder, stateAt, answerToFinal, failNextClose, closesOf } from './close-leaves-pass-fixture.js';

test('a FINAL pushed while another ruled run is asked runs the close in that pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  await wait(1500);
  const [first, second] = await askOrder(w);
  let pushedIn;
  answers.set(w.at('reruns', second), async () => {
    if (pushedIn === undefined) { pushedIn = inPass.getStore(); await pushFinal(w, first); }
    return nothing();
  });
  assert.ok(await until(() => paidFinal(w, first), 5000), 'the close logic ran on the pushed FINAL');
  assert.equal(paidFinal(w, first).pass, pushedIn, 'in the pass it was pushed in');
});

test('a FINAL pushed between two passes runs the close on the next', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  await wait(1500);
  let next;
  once.between = async () => { await pushFinal(w, w.eids[0]); next = passes + 1; };
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran on the pushed FINAL');
  assert.equal(paidFinal(w, w.eids[0]).pass, next, 'on the next pass');
  assert.equal(asked.filter((q) => q.pass === next && q.url === w.at('reruns', w.eids[1])).length, 1, 'whose close alone asks for the other run');
});

test('a FINAL pushed between two passes on the only run open runs the close before the watch ends', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1500);
  once.between = () => pushFinal(w, w.eids[0]);
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran on the pushed FINAL');
});

test('a run that turns FINAL while the close that read it still runs is closed on again', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1500);
  once.onMoney = () => {
    const runId = resultFinality(w.a.round, w.rid, w.eids[0]).askFinalOn;
    for (const seat of w.seats.slice(1)) {
      const bytes = finalSigBy(w, seat, w.eids[0], runId);
      w.a.round.putFinalSig(w.rid, w.eids[0], decodeFinalSig(splitSignedFinalSig(bytes).body), bytes, null, w.a.round.now());
    }
  };
  await w.restartA();
  assert.equal(stateAt(w), 'FINAL');
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran again');
});

test('a close that threw runs again, and the other run, taken to FINAL by one ask later, is closed too', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true, late: true });
  await wait(1500);
  const [first, second] = w.eids;
  const threw = failNextClose(w);
  answerToFinal(w, first);
  assert.ok(await until(() => paidFinal(w, first), 5000), 'the close that threw ran again');
  assert.ok(threw());
  answerToFinal(w, second);
  assert.ok(await until(() => paidFinal(w, second), 5000), 'and the next move runs it');
});

test('a close that threw runs again, and a FINAL pushed later is closed while a third run keeps the watch', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 3, third: true });
  await wait(1500);
  const [first, , third] = w.eids;
  const threw = failNextClose(w);
  await pushFinal(w, third);
  assert.ok(await until(() => paidFinal(w, third), 5000), 'the close that threw ran again');
  assert.ok(threw());
  await pushFinal(w, first);
  assert.ok(await until(() => paidFinal(w, first), 5000), 'and the next move runs it');
});

/** Seven seats, and a run whose re-run agreed and is posted: it waits, PROVISIONALLY_FINAL, for FINAL signatures that nobody sends here. */
async function waitingRerun(t) {
  const w = await seven({ finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500, rerunMs: 60000 } });
  t.after(() => w.close());
  const { round } = w.holder;
  signRun(w, 'agrees', () => ({}));
  const eid = results(w, 'dissents', 3);   // 4 of 7 in time: no quorum, so the entry goes to the re-run window
  const at = win(w);
  skipTo(at.finalAfterMs + 50);
  // a fifth result, late: the run has its quorum (so the close lists it) but not in time
  const mine = round.results(w.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(round.pubkey));
  const late = { ...decodePlayerResult(splitSignedResult(mine.bytes).body), nodePubkey: schnorr.getPublicKey(w.others[3]) };
  round.putResult(w.rid, eid, late.nodePubkey, resultId(late), joinSignedResult(encodePlayerResult(late), schnorr.sign(resultId(late), w.others[3])));
  await w.finalBy('agrees', 5);
  assert.ok(await until(() => round.reruns(w.rid, eid).length === 1), 'the holder re-ran');
  rerunsIn(w, 4, { keys: w.others.slice(1), over: { score: 77 } });
  rerunsIn(w, 1, { over: { score: 77 } });
  const other = round.reruns(w.rid, eid).find((r) => toHex(r.signerNodePubkey) !== toHex(round.pubkey));
  const { result } = decodeRerunResult(splitSignedRerun(other.bytes).body);
  for (const secret of w.others.slice(0, 5)) {
    const signerNodePubkey = schnorr.getPublicKey(secret);
    const p = { roundId: w.rid, playerPubkey: result.playerPubkey, transcriptHash: result.transcriptHash, signerNodePubkey, blockHash: new Uint8Array(32).fill(7) };
    round.putPosting(w.rid, eid, signerNodePubkey, joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), secret)));
  }
  assert.equal(stateOf(w, eid).state, 'PROVISIONALLY_FINAL', stateOf(w, eid).why);
  const linesOn = (state) => money.filter((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)
    && m.text.includes(`${toHex(eid).slice(0, 8)} FAILED agreed=y live=${state}`)).length;
  assert.ok(await until(() => linesOn('PROVISIONALLY_FINAL') > 0), 'the close lists it waiting');
  return { w, eid, at, linesOn };
}

test('a waiting run is closed when its window closes, and again when a second objection then turns it VOID', { timeout: 90000 }, async (t) => {
  const { w, eid, at, linesOn } = await waitingRerun(t);
  const { round } = w.holder;
  await wait(1500);
  const had = closesOf(w);
  await wait(1500);
  assert.equal(closesOf(w), had, 'nothing moved: no close');
  skipTo(at.ownCloseMs + 1000);
  assert.ok(await until(() => closesOf(w) > had, 5000), 'the close logic ran when the window closed');
  await wait(1200);
  assert.equal(closesOf(w), had + 1, 'once');
  skipTo(at.ownCloseMs + 2000);
  const said = await object(w, eid);
  assert.equal(said.status, 201, await said.clone().text());
  assert.equal(stateOf(w, eid).state, 'VOID', stateOf(w, eid).why);
  assert.equal(round.noQuorum(eid), null, 'unwritten');
  assert.ok(await until(() => linesOn('VOID') > 0, 5000), 'the close logic ran on the VOID');
});

test('the no-quorum grace ends on a waiting run whose window has closed: the next pass closes and asks for the settlement', { timeout: 90000 }, async (t) => {
  const { w, eid, at } = await waitingRerun(t);
  const { settlements } = w.holder;
  settlements.retryUnsettled = async () => [];   // the finality watch alone: this asks for unsettled rounds on its own, by the clock
  let settled = 0;
  const settle = settlements.settle.bind(settlements);
  settlements.settle = (...args) => { settled++; return settle(...args); };
  // no close is still running: the last one is over, and two passes later it is still the last
  const atRest = async () => {
    for (const stop = Date.now() + 10000; Date.now() < stop;) {
      const last = w.holder.stakes();
      await last;
      const from = passes;
      await until(() => passes > from + 2);
      if (w.holder.stakes() === last) return true;
    }
    return false;
  };
  const first = closesOf(w);
  skipTo(at.ownCloseMs + 1000);
  assert.ok(await until(() => closesOf(w) > first, 5000) && await atRest(), 'the close on its closed window is over');
  assert.equal(stateOf(w, eid).holdsRound, true, 'the round waits out the grace');
  assert.equal(settled, 0);
  const had = closesOf(w);
  skipTo(at.ownFinalAfterMs + Number(NO_QUORUM_FINAL_GRACE_MS) + 1000);
  assert.ok(await until(() => settled > 0, 5000), 'the settlement is asked for');
  assert.equal(stateOf(w, eid).state, 'PROVISIONALLY_FINAL', 'with the run still waiting');
  assert.ok(await atRest());
  assert.equal(closesOf(w), had + 1, 'one more close');
});

test('every run objected and re-run between two passes: the round stops waiting once their first window has closed', { timeout: 90000 }, async (t) => {
  const w = await seven({ finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500 } });
  t.after(() => w.close());
  const { round, settlements } = w.holder;
  const names = ['agrees', 'dissents'];
  for (const name of names) signRun(w, name, () => ({}));
  const listed = (name) => money.some((m) => m.text.includes(`${toHex(w.runs[name].eid).slice(0, 8)} FAILED agreed=y live=PROVISIONALLY_FINAL`));
  const at = win(w);
  skipTo(at.openMs + 50);
  assert.ok(await until(() => names.every(listed)), 'the close lists them waiting');
  let settled = 0;
  const settle = settlements.settle.bind(settlements);
  settlements.settle = (...args) => { settled++; return settle(...args); };
  await wait(1500);
  assert.equal(settled, 0, 'the round waits on their first window');
  await new Promise((done) => {
    once.between = () => {
      for (const name of names) {
        round.object(w.rid, w.runs[name].eid, null, new Uint8Array([1]), testNow());
        w.rerunBy(name, 6);
      }
      done();
    };
  });
  for (const name of names) assert.ok(stateOf(w, w.runs[name].eid).rerun.runId, `${name} is on its re-run`);
  skipTo(at.closeMs + 1000);
  assert.ok(await until(() => settled > 0, 5000), 'the round settles without them');
});
