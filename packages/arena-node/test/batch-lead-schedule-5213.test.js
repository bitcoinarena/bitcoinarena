// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wait } from './window-fixture.js';
import { skipTo } from './test-clock.js';
import { setOf, lastSlot, slowed, is, leadAndCheck, fourSigned } from './batch-last-slot-fixture.js';
import { simulateLeads } from './lead-sim-5213.js';

for (const start of [1000, 1100]) {
  test(`#5213 (schedule 1, held ${start}): three seats 650 ms on every proposal and k-1 signed by four, begun at +${start}: k-1 and O2 certify`, { timeout: 170000 }, async () => {
    const s = await lastSlot();
    try {
      fourSigned(s);
      await simulateLeads(s, async (fixture) => {
        slowed(s, async (url) => { if ([s.slow, s.s2, s.s3].some((d) => is(d, url, 'proposal'))) await wait(650); });
        await leadAndCheck(fixture, `held ${start}`, [s.k - 1], { start, settle: true });
      });
    } finally { await s.w.close(); }
  });
}

for (const [ms, start] of [[550, 0], [650, 100]]) {
  test(`#5213 (schedule 2, void ask ${ms} ms, +${start}): a seat 700 ms on every proposal and three void asks of ${ms} ms: k-1 and O2 certify`, { timeout: 170000 }, async () => {
    const s = await lastSlot();
    try {
      fourSigned(s);
      await simulateLeads(s, async (fixture) => {
        slowed(s, async (url) => {
          if (is(s.slow, url, 'proposal')) await wait(700);
          if ([s.slow, s.s2, s.s3].some((d) => is(d, url, 'void-ask'))) await wait(ms);
        });
        await leadAndCheck(fixture, `void ask ${ms}`, [s.k - 1], { start, settle: true });
      });
    } finally { await s.w.close(); }
  });
}

test('#5213 (schedule 3, one slow seat late): begun at +1600, one seat 480 ms on every proposal: k certifies O1 and O2 before its limit', { timeout: 170000 }, async () => {
  const s = await lastSlot();
  try {
    skipTo(s.k * s.B + 30);
    await simulateLeads(s, async (fixture) => {
      slowed(s, async (url) => { if (is(s.slow, url, 'proposal')) await wait(480); });
      await leadAndCheck(fixture, 'one slow late', [], { start: 1600, settle: true, want: [s.O1, s.O2] });
    });
  } finally { await s.w.close(); }
});

for (const late of [0, 10]) {
  test(`#5213 (schedule 4, expired +${late}): k-1 decided, begun ${late} ms past the last start for k: lead() is back and no seat ever holds k`, { timeout: 170000 }, async () => {
    const s = await lastSlot();
    const { w, k, B, Lk, Lp, L2, s1, s2, O1, states, sign } = s;
    try {
      skipTo(k * B + 30);
      const prev = setOf(w, k - 1, Lp, [O1]);
      const sigs = [Lp, s1, L2, Lk, s2].map((d) => sign(prev, d));
      for (const d of w.nodes) { const x = d.orderBook.certify(w.rid, { record: prev, sigs }); assert.ok(x.ok, `setup: seat ${w.nodes.indexOf(d)} holds k-1 certified: ${x.why}`); }
      await simulateLeads(s, async ({ at, since }) => {
        const limitMs = Math.min(Lk.orderBook.maxLagMs, w.nodes.length * B);
        await at((k + 1) * B + limitMs - Math.floor(B / 10) + late);
        const got = await Lk.orderBook.lead(w.rid, k);
        const endedMs = since(), held = states(k);
        console.log(`  MEASURED #5213 schedule expired +${late}:`, JSON.stringify({ B, ok: got.ok, why: got.why, endedMs, limitMs, k: held.join(',') }));
        assert.ok(endedMs < limitMs, `lead(k) ended ${endedMs} ms after k's cutoff, past its limit ${limitMs} ms`);
        assert.equal(got.ok, false);
        assert.deepEqual(held, Array(7).fill('ABSENT'), 'a seat holds something of k at the return of its expired lead');
        await wait(500);
        assert.deepEqual(states(k), Array(7).fill('ABSENT'), 'a seat signed something of k after its expired lead was back');
      });
    } finally { await w.close(); }
  });
}
