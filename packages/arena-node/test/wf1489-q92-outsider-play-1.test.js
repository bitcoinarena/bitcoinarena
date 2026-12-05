// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 outsider-play-1 (gap in #3045 / #2838): POST /first-mark awaits receiptsKnownOf (GET /receipts from up to 16 peers)
// for every stranger request carrying late evidence for a first mark the seat does not hold. #3045 only skips the pulls once
// the seat has RECORDED an ENTRY_VOID. For a run the committee carried (enough receipts, so no Void is ever recorded) at a seat
// that missed the first mark, a stranger replays the public first mark (no batches, so the seat can never store it) with the
// player's public later mark as evidence: every POST fans out one GET /receipts per peer, with no cache, forever.
// Safe: repeats of the same request ask the peers at most once (as lateByPeersOnce does on /play).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sevenSignerNodes, joinWithTwoFirstMarks, say, wait, toHex } from './five-of-seven-fixture.js';

test('wf1489-q92-outsider-play-1: replayed POST /first-mark of a carried run pulls /receipts from every peer each time', async () => {
  const w = await sevenSignerNodes('lock', { endIn: 25000 });
  const realFetch = globalThis.fetch;
  let receiptPulls = 0;
  try {
    const run = await joinWithTwoFirstMarks(w, 'lock');
    await w.down(6);
    // the player plays honestly at seats 0-5: six receipts of the first mark, the run is carried
    for (const i of [0, 1, 2, 3, 4, 5]) for (const m of run.first) await say(w.signerNodes[i].port, m);
    await wait(1500);
    await w.back(6);
    await wait(500);
    const holds6 = !!w.signerNodes[6].round.firstMarkHeld(w.rid, run.eid);
    // a stranger: the public first mark (no batches) and the player's public mark past the line as "evidence"
    const body = JSON.stringify({ mark: toHex(run.first[1]), entryVoid: { kind: 'mark', evidence: toHex(run.past[1]) } });
    // the player's own later mark must be public somewhere: send it to seat 0 (as the honest client does)
    for (const m of run.past) await say(w.signerNodes[0].port, m);
    await wait(300);
    const port = w.signerNodes[6].port;
    globalThis.fetch = (u, o) => { if (String(u).includes('/receipts?')) receiptPulls++; return realFetch(u, o); };
    const REPEATS = 20;
    const said = [];
    for (let i = 0; i < REPEATS; i++) {
      const r = await realFetch(`http://127.0.0.1:${port}/first-mark`, { method: 'POST', body });
      said.push(`${r.status} ${(await r.text()).slice(0, 120)}`);
    }
    globalThis.fetch = realFetch;
    const facts = { holds6, holds6After: !!w.signerNodes[6].round.firstMarkHeld(w.rid, run.eid),
      void6: !!w.signerNodes[6].round.entryVoid(run.eid), said: [...new Set(said)], receiptPulls,
      peers: w.signerNodes[6].verifier.peersOf(w.rid).length };
    console.log('  FACTS wf1489-q92-outsider-play-1:', JSON.stringify(facts));
    assert.equal(holds6, false, 'setup: seat 6 holds the first mark');
    assert.equal(facts.void6, false, 'setup: seat 6 recorded a Void (that is #2838/#3045 territory)');
    assert.ok(receiptPulls <= facts.peers,
      `${REPEATS} stranger replays of one carried run's public first mark made seat 6 pull GET /receipts ${receiptPulls} times (${facts.peers} peers)`);
  } finally { globalThis.fetch = realFetch; await w.close(); }
});
