// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipTo } from './test-clock.js';
import { lastSlot } from './batch-last-slot-fixture.js';
import { Simulation, network, CALIBRATED } from './lead-sim-5213.js';
import { toHex } from '../../arena-protocol/src/hash.js';

// ruling 16690: the old leader certified O1 and O2 in these cells 7-24 ms before D, inside LEAD_MARGIN_MS = 50
for (const [ms, starts] of [[62, [135, 130, 125, 120]], [600, [675, 670, 665, 660]]]) {
  for (const before of starts) {
    test(`#5213 (margin, three seats ${ms} ms on every proposal, D -${before}): lead(k) ends before D with nothing of k, and O1 and O2 wait unbatched for k+1`, { timeout: 170000 }, async () => {
      const s = await lastSlot();
      const { w, k, Lk, slow, s2, s3, O1, O2, states } = s;
      try {
        const cutoff = Lk.orderBook.cutoffOf(k), limitMs = Math.min(Lk.orderBook.maxLagMs, w.nodes.length * s.B);
        const sim = new Simulation(cutoff + limitMs - before).start();
        const net = network(sim, w.nodes, { ...CALIBRATED, delay: (from, to, url) => (from === Lk && url.pathname === '/batch-proposal' && [slow, s2, s3].includes(to) ? ms : 0) });
        try {
          const got = await sim.until(Lk.orderBook.lead(w.rid, k));
          const endedMs = sim.t - cutoff, held = states(k);
          await sim.advance(500);
          const batched = (o) => w.nodes.map((d) => d.round.db.prepare('SELECT batch FROM market_orders WHERE order_id = ?').get(toHex(o.eid))).filter((r) => r && r.batch !== null).length;
          console.log(`  MEASURED #5213 margin ${ms} D-${before}:`, JSON.stringify({ B: s.B, ok: got.ok, empty: got.empty, why: got.why, endedMs, limitMs, k: held.join(','), O1: batched(O1), O2: batched(O2) }));
          assert.ok(endedMs < limitMs, `lead(k) ended ${endedMs} ms after k's cutoff, at or past D ${limitMs} ms`);
          assert.deepEqual(held, Array(7).fill('ABSENT'), 'a seat holds something of k at the return of its lead');
          assert.deepEqual(states(k), Array(7).fill('ABSENT'), 'a seat holds something of k 500 ms after its lead was back');
          assert.equal(batched(O1), 0, 'O1 is in a batch at some seat: it should wait for k+1');
          assert.equal(batched(O2), 0, 'O2 is in a batch at some seat: it should wait for k+1');
        } finally {
          await sim.stop();
          net.restore();
          skipTo(sim.t + 1);
        }
      } finally { await w.close(); }
    });
  }
}
