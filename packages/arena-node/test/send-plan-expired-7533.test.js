// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7533: two seats of seven keep a send plan whose invoice has run out (fewer than it takes for it to have stood anywhere, five being needed). With every
// seat up the proposer's loop solves it: the others refuse the run-out invoice and hand over their own, and the plan is made anew. With one more seat not
// answering, the four that would take the new plan are one short, and the two that keep the old one give it up only for a plan that sorts lower: the settlement
// must still form, since six of seven seats are up and nothing of the round is settled or sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, METADATA } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { testInvoice } from './bolt11-fixture.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { sha256, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const WALKER = { ...LOSER, name: 'walker', key: b32(0x21) };
// an invoice that ended two hours ago, on a payment hash that sorts before any a wallet would draw
const oldHash = (i) => { const h = new Uint8Array(32); h[31] = i + 1; return h; };
const runOut = (row, i) => {
  const preimageHash = oldHash(i);
  return { ...row, paymentHash: toHex(preimageHash), invoice: testInvoice({ amountMsat: BigInt(row.invoiceMsat), paymentHash: preimageHash,
    descriptionHash: sha256(new TextEncoder().encode(METADATA)), timestamp: Math.floor(Date.now() / 1000) - 3 * 3600 }) };
};

/** Seven seats; at the first send plan handed out, two other seats are made to keep the run-out plan, and `down` more stop answering. */
async function play({ down }) {
  const port = lockPort();
  const w = await lockRound({ port, n: 7, serveOpts: { doorSweepMs: 250, winningsEveryMs: 300, donationSets: [TEST_DONATION_SET_REGTEST] } });
  const facts = { keepers: [], dead: [], planted: 0, offered: [] };
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) {
    const real = d.settlements.fetcher;
    d.settlements.fetcher = async (u, o) => {
      const url = String(u);
      if (facts.dead.includes(d) || facts.dead.some((x) => url.startsWith(`${base(x)}/`))) throw new Error('that seat does not answer');
      if (!facts.planted && o && o.method === 'POST' && url.includes('/settle-sends?')) {
        const others = w.nodes.filter((x) => x !== d && x !== w.a);   // the state is read at w.a: it stays a seat like any other
        facts.keepers = others.slice(0, 2);
        facts.dead = others.slice(2, 2 + down);
        const rows = JSON.parse(o.body);
        for (const keeper of facts.keepers) for (const [i, r] of rows.entries()) {
          const old = r.invoice ? runOut(r, i) : r;
          keeper.round.putSendPlan({ entryId: fromHex(old.entry), roundId: w.rid, attempt: 0, address: old.address, invoice: old.invoice, paymentHash: old.paymentHash,
            invoiceMsat: BigInt(old.invoiceMsat), payoutMsat: BigInt(old.payoutMsat), owedMsat: BigInt(old.owedMsat), gatewayUrl: old.gatewayUrl, gatewayPk: old.gatewayPk,
            expiration: BigInt(old.expiration), donation: true, why: 'kept from before' });
          facts.planted += 1;
        }
        if (facts.dead.some((x) => url.startsWith(`${base(x)}/`))) throw new Error('that seat does not answer');
      }
      return real(u, o);
    };
  }
  await lockAndPlay(w, WALKER, { noMarks: true });
  await closeRound(w);
  return { w, port, facts };
}

const report = (w, facts, st) => `settlement ${st && st.state}${st && st.why ? ` (${String(st.why).slice(0, 300)})` : ''}; rows planted ${facts.planted} at 2 seats; seats not answering ${facts.dead.length}`;

test('#7533 two seats keep a plan whose invoice has run out, every seat up: the plan is made anew and the round settles', async (t) => {
  const { w, facts } = await play({ down: 0 });
  try {
    const st = await untilSettled(w, 60000);
    t.diagnostic(report(w, facts, st));
    assert.ok(facts.planted > 0, 'no send plan was handed out: the round wants none');
    assert.equal(st.state, 'ACCEPTED', report(w, facts, st));
  } finally { await w.close(); }
});

test('#7533 the same with one more seat not answering: six of seven are up, and the round still settles', async (t) => {
  const { w, facts } = await play({ down: 1 });
  try {
    let st = null;
    try { st = await untilSettled(w, 60000); } catch (e) { st = { state: 'not settled in 60 s', why: e.message }; }
    await wait(100);
    t.diagnostic(report(w, facts, st));
    assert.ok(facts.planted > 0, 'no send plan was handed out: the round wants none');
    assert.equal(st.state, 'ACCEPTED', report(w, facts, st));
  } finally { await w.close(); }
});
