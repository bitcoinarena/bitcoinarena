// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skipTo } from './test-clock.js';
import { lastSlot } from './batch-last-slot-fixture.js';
import { Simulation, network, MEASURED } from './lead-sim-5213.js';
import { toHex } from '../../arena-protocol/src/hash.js';

// THE RE-REVIEW OF w3v9 (kanban #5213, High 2), on the simulated clock: O1 reaches three seats 10 ms after the close, so k's set leaves it out and
// k's leader reads the round's certificates before it signs (acceptSynced). Every one of those reads takes 259 ms more, so the read ends after k's
// lead has to. The lead is refused, so no seat may hold k then or later, and lead() is back before k's limit.
for (const late of [0, 2, 4, 6, 8]) {
  test(`#5213 (sync after refusal, limit -${302 - late}): k's leader reads the certificates 259 ms slower: no seat holds k and lead() is back in time`, { timeout: 170000 }, async () => {
    const s = await lastSlot();
    const { w, k, Lk, slow, s2, s3, O1, states } = s;
    try {
      const close = Number(w.c.entryCloseMs);
      for (const d of [slow, s2, s3]) d.round.db.prepare('UPDATE market_orders SET received_ms = ? WHERE order_id = ?').run(close + 10, toHex(O1.eid));
      const cutoff = Lk.orderBook.cutoffOf(k), limitMs = Math.min(Lk.orderBook.maxLagMs, w.nodes.length * s.B), start = limitMs - 302 + late;
      const sim = new Simulation(cutoff + start).start();
      const net = network(sim, w.nodes, { ...MEASURED, delay: (from, to, url) => (from === Lk && url.pathname === '/book-certificates' ? 259 : 0) });
      try {
        const got = await sim.until(Lk.orderBook.lead(w.rid, k));
        const endedMs = sim.t - cutoff, held = states(k);
        await sim.advance(500);
        const after = states(k);
        console.log(`  MEASURED #5213 sync after refusal +${start}:`, JSON.stringify({ B: s.B, ok: got.ok, why: got.why, endedMs, limitMs, k: held.join(','), after: after.join(',') }));
        assert.ok(endedMs < limitMs, `lead(k) ended ${endedMs} ms after k's cutoff, at or past its limit ${limitMs} ms`);
        assert.equal(got.ok, false, `lead(k) is not refused: ${JSON.stringify(got).slice(0, 200)}`);
        assert.deepEqual(held, Array(7).fill('ABSENT'), 'a seat holds something of k at the return of its refused lead');
        assert.deepEqual(after, Array(7).fill('ABSENT'), 'a seat holds something of k 500 ms after its refused lead was back');
      } finally {
        await sim.stop();
        net.restore();
        skipTo(sim.t + 1);
      }
    } finally { await w.close(); }
  });
}
