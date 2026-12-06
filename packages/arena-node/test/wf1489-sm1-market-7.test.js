// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 state machine audit (markets, SM-1 BATCH x the return door): A LAPSED BATCH HOLDS EVERY OTHER ORDER OF THE ROUND "PENDING"
// FOR GOOD AT THE SEATS THAT SIGNED IT. #4123 / ruling #4356 part 2 made an undecided batch LAPSE 10 s after its cutoff: lead() passes it
// over, #signGuard signs above it and the settlement (#bookPlan, pending({ lapsedOut: true })) counts it as not filled. But standing() -
// what the return door (forfeit #bookReturn), the stake-secret handout (stake-secret.js) and the explorer read - still asks pending()
// UNFILTERED: any lapsed batch a seat signed keeps `inPending` true for every order of the round, forever (a lapse never becomes a void
// and never is certified). Order T, placed and cancelled in later certified batches, is never in the lapsed set; the seats that did not
// sign the lapsed set hand T's locks back, the ones that did refuse "in a batch not decided yet" for good.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, cancelId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-sm1m7', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `sm1m7${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 sm1 market 7: a lapsed batch a seat signed keeps every other order of the round "in a batch not decided yet" there for good', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const post = async (d, rec) => { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) }); return `${r.status} ${(await r.text()).slice(0, 90)}`; };
  const leadNext = async () => {
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const got = await leaderOf(k).orderBook.lead(w.rid, k).catch((e) => ({ ok: false, why: e.message }));
    return { k, ...got };
  };
  try {
    const R = await order(0, YES, 70);
    // batch k: its leader's set (R) reaches only three other seats (POSTs lost) - 4 signatures of the 5 needed; nothing decides it
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const Lk = leaderOf(k);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 3)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(R.eid)] });
    const recK = { k: String(k), orders: [toHex(R.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    const posts = []; for (const d of signers) posts.push(await post(d, recK));
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k) === 'SIGNED'), `k not signed by its four: ${posts.join(' | ')}`);
    // past the lapse: the book goes on (ruling #4356 part 2)
    skipTo((k + 1) * B + 10000 + 50);
    const T = await order(1, NO, 40);
    const b1 = await leadNext();
    const certifiedT = w.nodes.filter((d) => d.orderBook.batchState(w.rid, b1.k) === 'CERTIFIED').length;
    // T's player cancels it; the next batch carries the cancel
    const sig = ed25519.sign(cancelId({ roundId: w.rid, entryId: T.eid }), T.session);
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(T.eid)}`, { method: 'POST', body: sig })));
    const b2 = await leadNext();
    const certifiedCancel = w.nodes.filter((d) => d.orderBook.batchState(w.rid, b2.k) === 'CERTIFIED').length;
    const view = w.nodes.map((d) => {
      const s = d.orderBook.standing(w.rid, T.eid);
      return { signedK: signers.includes(d), kState: d.orderBook.batchState(w.rid, k), cancelled: !!s.cancelled, filled: !!s.filled, inPending: !!s.inPending,
        settlementPending: d.orderBook.pending(w.rid, { lapsedOut: true }).length };
    });
    const forfeits = [];
    for (const d of w.nodes) { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(T.eid)}`); forfeits.push(`${r.status} ${(await r.text()).slice(0, 70)}`); }
    console.log('  MEASURED sm1-market-7:', JSON.stringify({ k, posts, b1: { k: b1.k, ok: b1.ok, why: b1.why || null, certifiedT }, b2: { k: b2.k, ok: b2.ok, why: b2.why || null, certifiedCancel }, view, forfeits }, null, 1));
    assert.ok(certifiedT >= 5 && certifiedCancel >= 5, 'the book moved on past the lapsed batch');
    assert.ok(view.every((v) => v.cancelled && !v.filled), 'T is cancelled, unfilled at every seat');
    for (const [i, v] of view.entries())
      assert.equal(v.inPending, false, `seat ${i} (signed lapsed batch ${k}: ${v.signedK}, settlement counts ${v.settlementPending} pending) holds cancelled order T `
        + `"in a batch not decided yet" for good - its forfeit: ${forfeits[i]}`);
  } finally { await w.close(); }
});
