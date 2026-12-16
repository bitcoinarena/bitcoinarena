// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 longrun-play 1: AFTER THE TRANSCRIPT PRUNE, A STRANGER'S REPLAY OF THE PUBLIC FIRST MARK VOIDS A FINAL RUN.
//
// Safe behaviour: a run that started, was receipted by every seat and is FINAL can never be recorded ENTRY_VOID later,
// however long the seat has run. transcript-prune.js deletes a round's `checkpoints` once its claim window ends, so the
// seat no longer "holds" the first mark (holdsMark reads `checkpoints`) and every peer's GET /receipts (a JOIN on
// `checkpoints`) answers nothing. The player's public first mark posted to POST /first-mark with needed-1 of its public
// receipts then reads as §16's outage: voidHere records ENTRY_VOID (state null - finality never checked), and GET /standing
// (and the season read, season-read.js resultOf) shows the FINAL winner as ENTRY_VOID, score 0.
import { test } from 'node:test';
import {
  answer, assert, closeAndSettle, finalAtBoth, joinAndBuild, say, signerNodes, toHex, wait,
} from './first-mark-fixture.js';
import { pruneTranscripts } from '../src/transcript-prune.js';
import { resultFinality } from '../src/finality.js';

test('a FINAL run stays FINAL: a replayed first mark after the claim-window prune records no ENTRY_VOID', async () => {
  const w = await signerNodes();
  try {
    const run = await joinAndBuild(w);
    for (const m of run.messages) for (const d of [w.a, w.b]) answer(await say(d.port, m));
    await closeAndSettle(w, run);
    assert.equal(await finalAtBoth(w, run), true, 'the run never became FINAL at both seats');
    // what anybody can fetch while the transcript is kept: the first mark's receipts (tick order, the first mark's first)
    const rb = new Uint8Array(await (await fetch(`http://127.0.0.1:${w.a.port}/receipts?round=${toHex(w.rid)}&entry=${toHex(run.eid)}`)).arrayBuffer());
    assert.ok(rb.length > 0, 'no receipts served');
    const SIGNED_RECEIPT_BYTES = rb.length / Number(w.a.round.receipts(w.rid, run.eid).count);
    const oneReceipt = toHex(rb.subarray(0, SIGNED_RECEIPT_BYTES));
    const before = await (await fetch(`http://127.0.0.1:${w.a.port}/standing?entry=${toHex(run.eid)}`)).json();

    // DAYS LATER: the claim window ends and each seat's hourly prune deletes the round's ticks, batches and checkpoints
    // (keptUntil 0 stands for "its contract's claim_window_days have passed", as transcriptKeptUntil reads a rules block)
    for (const d of [w.a, w.b]) pruneTranscripts({ db: d.round.db, nowMs: Date.now(), keptUntil: () => 0 });
    const peersReceipts = (await (await fetch(`http://127.0.0.1:${w.b.port}/receipts?round=${toHex(w.rid)}&entry=${toHex(run.eid)}`)).arrayBuffer()).byteLength;

    // A STRANGER posts the player's public first mark with ONE of its two public receipts
    const r = await fetch(`http://127.0.0.1:${w.a.port}/first-mark`, { method: 'POST',
      body: JSON.stringify({ mark: toHex(run.messages[1]), batches: [], receipt: oneReceipt, receipts: [] }) });
    const said = { status: r.status, body: await r.json() };
    await wait(200);
    const after = await (await fetch(`http://127.0.0.1:${w.a.port}/standing?entry=${toHex(run.eid)}`)).json();
    const facts = { finalBefore: resultFinality(w.a.round, w.rid, run.eid).state, peersReceiptsAfterPrune: peersReceipts, said,
      entryVoidAtA: !!w.a.round.entryVoid(run.eid), standingBefore: before.state, standingAfter: after.state };
    console.log('  FACTS:', JSON.stringify(facts));
    assert.equal(facts.entryVoidAtA, false, `a FINAL run was recorded ENTRY_VOID by a stranger's replay after the prune: ${JSON.stringify(facts)}`);
    assert.equal(facts.standingAfter, facts.standingBefore, `the standing changed: ${JSON.stringify(facts)}`);
  } finally { await w.close(); }
});
