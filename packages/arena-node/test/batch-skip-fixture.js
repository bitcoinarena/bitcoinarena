// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5213: the Up/Down book (seven seats unless `n` says) of the batch-skip tests (spec rulings 15957, 15989, 16071), with the helpers they share.
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5213f', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `sf5213${n}`, key: b32(0x50 + n), worldSecret: b32(0) });

export async function world({ B = 1000, interval = null, n = 7 } = {}) {
  const w = await lockRound({ n, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  if (interval) B = interval(Number(w.c.entryCloseMs));
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const rid = Buffer.from(w.rid);
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const at = async (ms) => { while (testNow() < ms) await wait(2); };
  const untilCutoff = (k) => at((k + 1) * B + 20);
  const order = (n, pick, price) => lockAndPlay(w, player(n), { noMarks: true, pick, order: { price } });
  // when each seat holding the order took it as tradable (a seat that does not hold it is left out)
  const receivedAt = (o) => w.nodes.map((d) => d.round.db.prepare('SELECT received_ms FROM market_orders WHERE order_id = ?').get(toHex(o.eid)))
    .filter(Boolean).map((r) => Number(r.received_ms));
  const received = (o) => Math.max(...receivedAt(o));
  const firstReceived = (o) => Math.min(...receivedAt(o));
  const states = (k) => w.nodes.map((d) => d.orderBook.batchState(w.rid, k));
  // batch k's orders as the seats that hold it store them (an unreachable seat holds none)
  const ordersOf = (k) => { for (const d of w.nodes) { const r = d.round.db.prepare('SELECT record FROM market_batches WHERE round_id = ? AND k = ?').get(rid, k); if (r) return JSON.parse(r.record).orders; } return null; };
  // the dishonest seat `bad` leads k-1 and lists a pending k-1 in every proposal it answers: its own pubkey as the leader, a junk signature
  const forge = (bad, kPrev) => {
    for (const d of w.nodes.filter((x) => x !== bad)) {
      const orig = d.orderBook.fetcher;
      d.orderBook.fetcher = async (u, o) => {
        const r = await orig(u, o);
        if (!String(u).includes(`:${bad.port}/batch-proposal`) || !r.ok) return r;
        const body = await r.json();
        body.pending = [...(body.pending || []), { k: String(kPrev), batchId: 'ab'.repeat(32), ownSig: '11'.repeat(64),
          record: { k: String(kPrev), orders: [], cancels: [], sells: [], leader: toHex(bad.round.pubkey), leaderSig: '22'.repeat(64) } }];
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      };
    }
  };
  // how many proposals seat `d` asks for from now on
  const countAsks = (d) => {
    const n = { asks: 0 }, orig = d.orderBook.fetcher;
    d.orderBook.fetcher = async (u, o) => { if (String(u).includes('/batch-proposal')) n.asks++; return orig(u, o); };
    return n;
  };
  const skippedEverywhere = (got, k) => {
    assert.equal(got.ok, false, `batch ${k} was led while k-1 is pending: ${JSON.stringify(got).slice(0, 200)}`);
    assert.equal(got.state, 'SKIPPED', `batch ${k} is not SKIPPED: ${got.why}`);
    assert.match(String(got.why), /^k-1 pending/);
    assert.deepEqual(states(k), Array(n).fill('ABSENT'), `a seat holds something of the skipped batch ${k}`);
  };
  const certifiedWith = (got, k, want) => {
    assert.equal(got.ok, true, `batch ${k}: ${got.why}`);
    assert.equal(got.certified, true, `batch ${k} was not certified: ${(got.refused || []).join(' | ')}`);
    assert.ok(states(k).filter((x) => x === 'CERTIFIED').length >= 5, `batch ${k} is not certified at the threshold: ${states(k).join(',')}`);
    assert.deepEqual(ordersOf(k), [...want].sort(), `batch ${k} does not carry exactly the orders it should`);
  };
  return { w, B, rid, leaderOf, at, untilCutoff, order, received, firstReceived, states, ordersOf, forge, countAsks, skippedEverywhere, certifiedWith };
}

