// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 attack audit q91 (one malicious seat operator), seat-entry 1: ONE BATCH LEADER FREEZES THE ORDER BOOK WITH AN ORDER ONLY
// n - needed + 1 SEATS COULD SIGN.
// An honest leader puts an order in batch k only when at least `needed` proposals list it (lead(), kanban #2103). A follower's POST /batch
// does not ask that: it signs any set whose orders IT verified before k's cutoff. So k's leader (one seat, modified code) puts in an order
// that, at k's cutoff, only itself and two honest seats hold tradable (a lock still on its way to the rest - or, as here, handed to three
// seats). Three signatures = n - needed + 1, so by #3384 k can never be void (a void needs `needed` decliners that signed nothing). The only
// way on is the late signature (#lateSign), and the four other honest seats can never give it: #check refuses an order this seat did not
// hold tradable before the cutoff, late or not. They decline: 4 declines < 5, 3 signatures < 5. k stays pending for good with all seven
// seats up and every later honest lead() refuses "batch k is still undecided": no batch is certified again, the settlement and every
// return door wait, every stake and fee lock of the market sits until its expiry.
// The safe behaviour: with at most one faulty seat (and all seven up), batch k ends CERTIFIED or VOID at every seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q91e1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q91e1${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('wf1489 q91 seat-entry 1: one leader\'s set with an order only 3 of 7 seats hold freezes the book; k must still be decided', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const post = async (d, rec) => { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(rec) }); return `${r.status} ${(await r.text()).slice(0, 90)}`; };
  try {
    // k: the next batch whose leader is M (the one faulty seat); H1, H2: two honest seats
    let k = Math.floor(testNow() / B) + 2;
    const M = leaderOf(k);
    const honest = w.nodes.filter((d) => d !== M);
    const [H1, H2] = honest;
    // a real order whose locks M, H1 and H2 verified before k's cutoff - the others hold its entry, not yet its locks
    const only = [M, H1, H2].map((d) => w.nodes.indexOf(d));
    const R = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: cents(60), only });
    while (leaderOf(k) !== M || testNow() > (k + 1) * B - 50) k += 1;
    await untilCutoff(k);
    const held = w.nodes.map((d) => !!d.round.stakeLock(R.eid));
    // and the order's locks reach the four other seats a moment after k's cutoff (the player's relay, the seats' own pull): tradable there
    // from batch k + 1 on, as an honest book would have it
    const locks = await (await fetch(`${base(H1)}/order-locks?entry=${toHex(R.eid)}`)).json();
    const lateLocks = {};
    for (const d of w.nodes.filter((x) => !only.includes(w.nodes.indexOf(x)))) {
      const s = await fetch(`${base(d)}/lock?entry=${toHex(R.eid)}`, { method: 'POST', body: JSON.stringify(locks.stake) });
      const f = await fetch(`${base(d)}/fee-lock?entry=${toHex(R.eid)}`, { method: 'POST', body: JSON.stringify(locks.fee) });
      lateLocks[w.nodes.indexOf(d)] = `${s.status}/${f.status}`;
    }
    // M's set for k: that one order, signed by M as k's leader, handed to every seat
    const ids = [toHex(R.eid)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
    const rec = { k: String(k), orders: ids, cancels: [], sells: [], leader: toHex(M.round.pubkey), leaderSig: toHex(schnorr.sign(id, M.round.identity.secret)) };
    const posts = {};
    for (const d of w.nodes) posts[w.nodes.indexOf(d)] = await post(d, rec);
    const lockNow = w.nodes.map((d) => !!d.round.stakeLock(R.eid));
    // honest seats lead every later batch for three turns of the committee (M too, honestly): k must be decided by one of them
    const leads = [];
    for (let j = k + 1; j <= k + 22; j++) {
      await untilCutoff(j);
      const g = await leaderOf(j).orderBook.lead(w.rid, j).catch((e) => ({ ok: false, why: e.message }));
      leads.push(`${g.ok} ${(g.why || '').replace(/\d{6,}/g, 'K').slice(0, 140)}`);
      if (w.nodes.every((d) => ['CERTIFIED', 'VOID'].includes(d.orderBook.batchState(w.rid, k)))) break;
    }
    const states = w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
    console.log('  MEASURED q91-seat-entry-1:', JSON.stringify({ k, leader: w.nodes.indexOf(M), lockHeldAt: held, lateLocks, lockNow, posts, states, leads: [...new Set(leads)] }, null, 1));
    // RULING #4356 2 (kanban #4123; #4212/#4216 measured after it): a batch neither certified nor void lapses 10 s after its cutoff and the
    // book goes on - the next batch is certified, and no order of the lapsed batch is matched again
    const heldK = w.nodes.map((d) => d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), k)).find(Boolean);
    const inK = heldK ? JSON.parse(heldK.record).orders : [];
    skipTo((k + 1) * B + 10000 + 50);
    const T = await lockAndPlay(w, { ...LOSER, name: 'q91e1-after', key: b32(0xee), worldSecret: b32(0) }, { noMarks: true, pick: YES, order: cents(55) });
    const kN = Math.floor(testNow() / B) + 1;
    await untilCutoff(kN);
    const led = await leaderOf(kN).orderBook.lead(w.rid, kN).catch((e) => ({ ok: false, why: e.message }));
    const statesN = w.nodes.map((d) => d.orderBook.batchState(w.rid, kN));
    const rowN = w.nodes.map((d) => d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(Buffer.from(w.rid), kN)).find(Boolean);
    const ordersN = rowN ? JSON.parse(rowN.record).orders : [];
    console.log('  MEASURED after the lapse:', JSON.stringify({ kN, decided: (led.decided || []).map((d) => [Number(d.k), d.state]), why: led.why || null, statesN }));
    assert.ok(statesN.filter((x) => x === 'CERTIFIED').length >= 5, `the book is frozen for good: batch ${kN} after k's lapse is not certified (${led.why}) - k ${states.join(', ')}`);
    assert.ok(ordersN.includes(toHex(T.eid)) && !ordersN.some((o) => inK.includes(o)), 'an order of the lapsed batch is matched again');
  } finally { await w.close(); }
});
