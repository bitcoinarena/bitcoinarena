// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4086 attack run r70-settle-1 (find-only): A DONATION LNURL THAT ANSWERS EACH SEAT WITH AN INVOICE OF ANOTHER NODE KEY STALLS THE
// WALK-AWAY'S WHOLE SETTLEMENT. The hold path of planSends (hole 1 (a)) plans a donation recipient HELD only when a seat's refusal says
// "the donation recipient does not answer here"; a recipient that DOES answer the checking seat, but with an invoice signed by another
// node key than the proposer's (a Lightning-address service with several nodes, or a donation endpoint run on purpose that way by a
// game developer naming it in the game's set), is refused by WinningsSend.check as "the send plan does not stand here: ... pays node X,
// and the address's own callback answers this signer node with invoices of node Y" - no hold, the loop breaks, the plan never reaches
// the threshold, and nothing of the round is settled: the walker's lock, the fee locks and every node's fee wait and expire back.
// SAFE: as with a recipient that does not answer, an unverifiable donation invoice is planned HELD and the round settles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockPort } from './lock-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled, proposerOf } from './lock-round-fixture.js';
import { LOSER, b32, wait } from './window-fixture.js';
import { testInvoice } from './bolt11-fixture.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';

const opKey = (o) => `${toHex(o.txid)}:${o.outIdx}`;

test('r70-settle-1: the donation set answers the checking seat with invoices of another node key - the walk-away still settles, the share HELD', async () => {
  const port = lockPort();
  const w = await lockRound({ port, serveOpts: { doorSweepMs: 250, winningsEveryMs: 500, donationSets: [TEST_DONATION_SET_REGTEST] } });
  try {
    const p = proposerOf(w);
    const seat = p === w.a ? w.b : w.a;
    // THE CHECKING SEAT IS ANSWERED by the same address, the same amount and description hash - from another node (another payee key)
    const own = seat.winnings.lnurlFetch;
    const OTHER_NODE = b32(0x5d);
    seat.winnings.lnurlFetch = async (url, o) => {
      const u = new URL(url);
      const r = await own(url, o);
      if (u.pathname !== '/cb' || u.host !== '127.0.0.1:18777') return r;
      void r;
      const invoice = testInvoice({ amountMsat: BigInt(u.searchParams.get('amount')), paymentHash: sha256(new TextEncoder().encode(`other ${Math.random()}`)),
        descriptionHash: sha256(new TextEncoder().encode(JSON.stringify([['text/plain', 'a BLWP winning']]))), secret: OTHER_NODE });
      return { json: async () => ({ pr: invoice, routes: [] }) };
    };
    const walker = await lockAndPlay(w, { ...LOSER, name: 'walker', key: b32(0x21) }, { noMarks: true });
    for (const stop = Date.now() + 60000; Date.now() < stop && !(w.a.round.results(w.rid, walker.eid).length && w.b.round.results(w.rid, walker.eid).length); await wait(250));
    await closeRound(w);
    let st = null;
    try { st = await untilSettled(w, 60000); } catch (e) { st = { state: 'NOT SETTLED', why: e.message }; }
    const claimed = port.settlements.some((x) => (x.claims || []).some((c) => opKey(c.outpoint) === opKey(walker.outpoint)));
    console.log('  FACTS:', JSON.stringify({ state: st && st.state, why: String(st && st.why).slice(0, 400), walkerLockClaimed: claimed }));
    assert.equal(st && st.state, 'ACCEPTED', `the walk-away is not settled: ${st && st.why}`);
    assert.ok(claimed, 'the walker\'s lock is not claimed');
  } finally { await w.close(); }
});
