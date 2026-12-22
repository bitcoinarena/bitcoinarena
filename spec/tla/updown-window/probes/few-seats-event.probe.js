// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5969 (spec/tla/updown-window): a cancel or sell that reached one or two seats before a batch's cutoff and the rest just after it. The leader puts
// it into its set (order-batch.js #leadOnce: every event any proposal hands), and every seat, the leader first, refuses a set with an event fewer than
// f + 1 = 3 proposals name (#reportsShown). Prints what the honest crossing orders of that moment get. Run it from packages/arena-node/test (a copy
// there): node --test --test-timeout=120000 few-seats-event.probe.js. It asserts nothing about the outcome: it measures.
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { cancelId, sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5969', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500, player = (n) => ({ ...LOSER, name: `p5969-${n}`, key: b32(0xb0 + n), worldSecret: b32(0) }), cents = (c) => ({ price: BigInt(c) * 1000n });

test('#5969 an event few seats hold at the cutoff, and the honest orders of that batch', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  // one batch as the tick leads it; `early(k)` runs before its cutoff, `late(k)` right after it, before the leader asks
  const batch = async ({ early = () => {}, late = () => {} } = {}) => {
    const k = Math.floor(testNow() / B) + 1;
    while (testNow() < k * B + 100) await wait(5);
    early(k);
    while (testNow() < (k + 1) * B + 2) await wait(2);
    late(k);
    const got = await leaderOf(k).orderBook.lead(w.rid, k);
    return { k, ok: got.ok, certified: !!got.certified, orders: (got.orderIds || []).length, sells: got.sells, why: got.why ? String(got.why).slice(0, 170) : undefined };
  };
  const filled = (e) => { const p = w.nodes[0].orderBook.ledger(w.rid).positions.get(toHex(e.eid)); return p ? String(p.shares[0] + p.shares[1]) : 'not in the book'; };
  const say = (what, x) => console.log(`  MEASURED ${what}: ${JSON.stringify(x)}`);
  try {
    const X = await order(0, YES, 60), Y = await order(1, NO, 60);
    say('control, two crossing orders', await batch()); say('X and Y hold', [filled(X), filled(Y)]);
    const P = await order(2, YES, 60), Q = await order(3, NO, 60);
    // X sells one share at 99c, a fresh nonce for each batch: one seat takes it before the cutoff, the others just after
    let nonce = 1n;
    const sell = () => { const f = { outcome: YES, price: 99000n, sharesMsat: 1000n, nonce: nonce++ };
      return { entry: toHex(X.eid), outcome: YES, price: '99000', sharesMsat: '1000', nonce: String(f.nonce), signature: toHex(ed25519.sign(sellId({ roundId: w.rid, entryId: X.eid, ...f }), X.session)) }; };
    for (let i = 0; i < 6; i++) {
      const s = sell(), one = w.nodes[i % 7];
      let at = null;
      const got = await batch({ early: () => { at = one.orderBook.ask(w.rid, 'sell', s); }, late: () => { for (const d of w.nodes) if (d !== one) d.orderBook.ask(w.rid, 'sell', s); } });
      say(`batch ${i + 1} with a sell one seat held at the cutoff (door ${at.ok ? 'took it' : at.why})`, { ...got, P: filled(P), Q: filled(Q) });
    }
    say('then a batch with nothing new', await batch()); say('P and Q hold', [filled(P), filled(Q)]);
    const R = await order(4, YES, 60), S = await order(5, NO, 60);
    const c = { entry: toHex(X.eid), signature: toHex(ed25519.sign(cancelId({ roundId: w.rid, entryId: X.eid }), X.session)) };
    say('a batch with a cancel two seats held at the cutoff', { ...await batch({ early: () => { for (const d of w.nodes.slice(0, 2)) d.orderBook.ask(w.rid, 'cancel', c); } }), R: filled(R), S: filled(S) });
  } finally { await w.close(); }
});
