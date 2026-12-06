// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 state machine audit (markets, SM-1 BATCH x SM-2 placement): A LAPSED BATCH'S CANCEL MAKES EVERY LATER BATCH LED BY A SEAT THAT
// DID NOT SIGN IT LAPSE TOO. #4123 / ruling #4356 part 2: a lapsed batch is passed over and "every order its sets name is held out" of the next
// (lead() heldOut) - its ORDERS only. A cancel (or sell) of the lapsed set stays batched (market_book_events.batch = j) at the seats that signed
// j and unbatched at the others. A leader that did not sign j carries the cancel again (eventBatched false here); every signer of j refuses the
// whole set (#signGuard: "that cancel ... is in batch j at this seat: a signed cancel or sell is in one batch only"). With 4 signers of j and
// needed 5 of 7, that batch can never be certified: it lapses, and so does the next one that leader (or any other non-signer) leads, until
// the close - and each lapsed set holds its own orders out of the book at its signers.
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
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-sm1m8', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `sm1m8${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 sm1 market 8: after a batch carrying a cancel lapses, a batch led by a seat that did not sign it is still certified', { timeout: 170000 }, async () => {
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
  const certifiedAt = (k) => w.nodes.filter((d) => d.orderBook.batchState(w.rid, k) === 'CERTIFIED').length;
  try {
    const X = await order(0, YES, 70);
    const k0 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k0);
    const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
    assert.ok(b0.ok && certifiedAt(k0) >= 5, `X is not in the book: ${b0.why}`);
    // X's player cancels; batch j's leader carries the cancel, but its set reaches only three other seats (POSTs lost): 4 of 5 signatures
    const csig = ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session);
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/cancel?entry=${toHex(X.eid)}`, { method: 'POST', body: csig })));
    const j = Math.floor(testNow() / B) + 1;
    await untilCutoff(j);
    const Lj = leaderOf(j);
    const signers = [Lj, ...w.nodes.filter((d) => d !== Lj).slice(0, 3)];
    const cancel = { entry: toHex(X.eid), signature: toHex(csig) };
    const id = bookBatchId({ roundId: w.rid, k: BigInt(j), orderIds: [toHex(cancelId({ roundId: w.rid, entryId: X.eid }))] });
    const recJ = { k: String(j), orders: [], cancels: [cancel], sells: [], leader: toHex(Lj.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lj.round.identity.secret)) };
    const posts = []; for (const d of signers) posts.push(await post(d, recJ));
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, j) === 'SIGNED'), `j not signed by its four: ${posts.join(' | ')}`);
    // past j's lapse (ruling #4356 part 2): the next batch led by a seat that did NOT sign j
    skipTo((j + 1) * B + 10000 + 50);
    const T = await order(1, NO, 40);
    let kN = Math.floor(testNow() / B) + 1;
    while (signers.includes(leaderOf(kN))) kN++;
    await untilCutoff(kN);
    const led = await leaderOf(kN).orderBook.lead(w.rid, kN).catch((e) => ({ ok: false, why: e.message }));
    const states = w.nodes.map((d) => `${signers.includes(d) ? 'signer' : 'other'}:${d.orderBook.batchState(w.rid, j)}/${d.orderBook.batchState(w.rid, kN)}`);
    console.log('  MEASURED sm1-market-8:', JSON.stringify({ j, kN, posts, led: { ok: led.ok, cancels: led.cancels, orders: (led.orderIds || []).length, heldBy: led.heldBy, certified: led.certified,
      decided: (led.decided || []).map((d) => [Number(d.k), d.state]), refused: led.refused, why: led.why || null }, states }, null, 1));
    assert.ok(led.ok && led.orderIds.includes(toHex(T.eid)), `T is not in batch ${kN}: ${led.why}`);
    assert.ok(certifiedAt(kN) >= 5, `batch ${kN} (led by a seat that did not sign the lapsed batch ${j}) is never certified: it carries j's cancel again and every signer of j refuses it - ${JSON.stringify(led.refused)}`);
  } finally { await w.close(); }
});
