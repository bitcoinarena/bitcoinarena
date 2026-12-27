// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7646: THE DOOR SIGNS NO RUN THAT IS RUNNING. Measured on seven seats, three of them frozen from before the start to 25 s after it: the door found
// no first mark and asked the peers; they answered late, the first mark had come and was carried meanwhile, and every seat signed the running run
// FAILED 0 at its first mark - its player delivered it 65 s later. Two real seats, a real stake, the door swept as on a live seat; both answer
// GET /receipts late, as a seat that stood still does.
import { test } from 'node:test';
import { assert, signerNodes, joinAndBuild, closeAndSettle } from './first-mark-fixture.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { resultFinality } from '../src/finality.js';
import { testNow } from './test-clock.js';
import { contractFor, say, wait } from './window-fixture.js';

const until = async (what, f, ms) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(50)) if (f()) return; assert.fail(`not within ${ms} ms: ${what}`); };
// the round's start 4 s from now, on the fixtures' clock
const span = (() => { const c = { ...contractFor([1, 2]), startDeadlineTicks: undefined }; return Number(roundEndMs(c) - c.startTimeMs); })();

test('#7646: a first mark that comes while the door waits for the peers: nothing is signed while the round is open, the close signs the delivered run', { timeout: 115000 }, async () => {
  const w = await signerNodes({ endIn: span + 4000, serveOpts: { doorSweepMs: 250 } });
  try {
    const run = await joinAndBuild(w, { firstAt: 720 });
    const seats = [w.a, w.b], own = (d) => d.round.results(w.rid, run.eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}`; });
    let frozen = true; const waiting = new Map(seats.map((d) => [d, []]));
    for (const d of seats) {
      const doors = d.http.listeners('request'); d.http.removeAllListeners('request');
      const answer = (req, res) => doors.forEach((f) => f.call(d.http, req, res));
      d.http.on('request', (req, res) => (frozen && req.url.startsWith('/receipts') ? waiting.get(d).push(() => answer(req, res)) : answer(req, res)));
    }
    await until('both doors asked the other seat', () => seats.every((d) => waiting.get(d).length > 0), 60000);
    assert.ok(testNow() - Number(w.c.startTimeMs) >= 20000, 'the door asks only past the start window');
    assert.ok(seats.every((d) => !d.round.firstMarkHeld(w.rid, run.eid) && own(d).length === 0), 'no first mark and nothing signed yet');
    for (const d of seats) for (const m of run.messages.slice(0, 2)) assert.doesNotMatch(String(await say(d.port, m)), /^error/);
    assert.ok(seats.every((d) => d.round.firstMarkHeld(w.rid, run.eid)), 'the first mark is held at both seats');
    frozen = false; for (const l of waiting.values()) for (const go of l.splice(0)) go();
    await until('both doors are answered: what they waited for was carried', () => seats.every((d) => d.round.receiptCount(run.firstId) === 2), 15000);
    await wait(4000);                                    // the replay and the signature the door had begun
    const open = seats.map(own);
    for (const d of seats) for (const m of run.messages.slice(2)) assert.doesNotMatch(String(await say(d.port, m)), /^error/, 'the run goes on');
    await closeAndSettle(w, run);
    await until('both seats signed', () => seats.every((d) => own(d).length > 0), 30000);
    const facts = { open, closed: seats.map(own), finality: seats.map((d) => resultFinality(d.round, w.rid, run.eid).state) };
    console.log('  FACTS #7646:', JSON.stringify(facts));
    assert.deepEqual(facts.open, [[], []], 'a running run was signed at the door');
    assert.ok(facts.closed.flat().every((x) => x === 'DELIVERED'), JSON.stringify(facts));
  } finally { await w.close(); }
});
