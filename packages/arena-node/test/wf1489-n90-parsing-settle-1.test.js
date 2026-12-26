// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-parsing-settle-1: THE FIRST-PLAN DOOR (POST /settle-sends) TAKES THE ROW'S `attempt` AS SENT.
//
// winnings-send.js check() keeps each row under `attempt: Number(p.attempt || 0)` - the proposer's own number - while
// every reader of a FIRST plan filters `attempt === 0`. One seat of the round posts the honest plan (read at the public
// GET /settle-sends, so every invoice is the address's own and stands) with `attempt: 1` on each row, before the honest
// plan reaches the peers. Each seat checks the invoices, keeps the rows as attempt 1, and only then refuses (the planKey
// compare-and-set sees no attempt-0 row) - the rows stay on disk. sendPlansOf (the latest attempt per entry) now answers
// the forged "re-send" instead of the plan the settlement paid, dropPlannedSends never drops a plan again (a row with
// attempt != 0 blocks it), and the send drive treats the round as in a re-send it never made.
// Safe behaviour: the first-plan door keeps attempt 0 rows only (a row naming another attempt is refused before anything is kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lockPort } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import * as ask from '../src/send-plan-ask.js';

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };

test('one seat posts the honest first plan with attempt 1 on every row: no seat keeps a non-zero attempt from the first-plan door, and the recipients are paid', async () => {
  const port = lockPort();
  const w = await lockRound({ port, n: 3, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  const asker = proposerOf(w);
  const real = asker.settlements.fetcher;
  const facts = { posted: [] };
  let attacked = false;
  asker.settlements.fetcher = async (u, o) => {
    if (!attacked && o && o.method === 'POST' && String(u).includes('/settle-sends?')) {
      attacked = true;
      const honest = await (await fetch(`http://127.0.0.1:${asker.port}/settle-sends?round=${toHex(w.rid)}`)).json();
      const forged = honest.map((r) => ({ ...r, attempt: 1 }));
      const body = JSON.stringify(forged);
      for (const d of w.nodes) {
        if (d === asker) continue;
        const signer = w.nodes.find((x) => x !== d && x !== asker);   // ONE bad seat of the round, not the asker
        const headers = { [ask.SEND_PLAN_ASK_HEADER]: ask.signSendPlanAsk({ kind: ask.PLAN_ASK.PROPOSE, roundId: w.rid, body,
          secret: signer.round.identity.secret, pubkey: signer.round.pubkey }) };
        try {
          const r = await fetch(`http://127.0.0.1:${d.port}/settle-sends?round=${toHex(w.rid)}`, { method: 'POST', body, headers });
          facts.posted.push(`${r.status} ${(await r.text()).trim().slice(0, 140)}`);
        } catch (e) { facts.posted.push(`threw ${e.message}`); }
      }
    }
    return real(u, o);
  };
  try {
    await lockAndPlay(w, WALKER, { noMarks: true });
    await closeRound(w);
    // asked of the seat that settles: two of the three seats are enough, and a third that signs FINAL late hears of it only from a chain, which this test has none of (kanban #7692)
    const st = await untilSettled({ ...w, a: asker }, 60000);
    let sends = [];
    for (const stop = Date.now() + 30000; Date.now() < stop; await wait(250)) {
      sends = asker.round.sendPlansOf(w.rid).filter((r) => r.donation);
      if (sends.length && sends.every((r) => r.state === 'PAID')) break;
    }
    const kept = w.nodes.filter((d) => d !== asker).map((d) => d.round.sendAttemptsOf(w.rid).filter((r) => r.attempt !== 0).length);
    const latest = w.nodes.filter((d) => d !== asker).map((d) => d.round.sendPlansOf(w.rid).map((r) => `${r.attempt}:${r.state}`).join(','));
    console.log(`  FACTS n90-1: attacked ${attacked}; forged posts: ${facts.posted.join(' | ')}`);
    console.log(`  FACTS n90-1: settlement ${st.state}; non-zero attempts kept per peer ${JSON.stringify(kept)}; peers' sendPlansOf ${JSON.stringify(latest)}`);
    console.log(`  FACTS n90-1: asker sends ${JSON.stringify(sends.map((r) => [r.attempt, r.paymentHash.slice(0, 8), r.state]))}; gateway payments ${port.gatewayPayments.length}`);
    assert.ok(attacked, 'the asker never handed a plan out');
    assert.equal(st.state, 'ACCEPTED', st.why);
    assert.deepEqual(kept, kept.map(() => 0), `a seat kept a forged attempt-1 row from the first-plan door: ${JSON.stringify(kept)}`);
    assert.ok(sends.length && sends.every((r) => r.state === 'PAID'), `the recipients were not all paid: ${JSON.stringify(sends.map((r) => [r.attempt, r.state]))}`);
  } finally { asker.settlements.fetcher = real; await w.close(); }
});
