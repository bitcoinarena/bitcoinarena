// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4595 (wf20 c0-collusion-attest-1): A RISING MARKET'S "START" IS WHATEVER A DRAWN SEAT FIRST READS ANYWHERE INSIDE THE WINDOW.
// server.js opening() lists a source round for the whole window (startMs <= now < endMs), and DrawnAttestor.read() takes the first value
// it gets as the round's opening value. A drawn seat that was restarting over the window's opening (or whose source read failed then, or
// that got the round posted late) therefore compares the end value to a value read minutes later, and signs that outcome - not an
// abstention. Up/Down drawn seats refuse this case (windowRead, kanban #2461: a window not read is signed by nobody).
// Chain: one such honest seat (or two) signs the other side; two colluding drawn seats then pick between the two bodies - 3 honest + 2
// colluders = 5 on the side they like - or withhold and VOID the round.
// SAFE: a seat that did not read the opening value at the window's opening signs nothing (or the same outcome as the seats that did).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DrawnAttestor } from '../src/drawn-attestor.js';

test('#4595 a drawn seat that first reads a rising market mid-window does not sign an outcome against that late start', async () => {
  const roundId = new Uint8Array(32).fill(0x5a);
  const window = { startMs: 0n, endMs: 1_000_000n };
  const r = { roundId, window, source: { kind: 1, rule: 3 }, outcomes: ['Up', 'Down'] };
  // the source's value over time: 100 at the opening, 150 ten minutes in, 120 at the end
  const valueAt = (t) => (t < 300_000 ? 100 : t < 900_000 ? 150 : 120);
  const seat = (self, firstSeenMs) => {
    let clock = firstSeenMs;
    const a = new DrawnAttestor({
      verify: () => true, readPrice: async () => null, selfKey: self, sign: () => new Uint8Array(64), attestorsFor: () => [self],
      now: () => clock,
      // server.js opening(): every source round whose window holds `now`
      opening: () => (BigInt(clock) >= window.startMs && BigInt(clock) < window.endMs ? [r] : []),
      runSource: async (s, m) => {
        if (s.rule === 0) return { ok: true, out: valueAt(clock) };            // MARKET_RULE.VALUE: the opening read
        return { ok: true, out: valueAt(clock) > Number(m.start) ? 'Up' : 'Down' };   // the rises rule at the end
      },
    });
    return { a, at: (t) => { clock = t; } };
  };
  // seat A read the window's opening (5 s in); seat B was restarting over the opening and is first up 10 minutes in
  const A = seat('aa'.repeat(32), 5_000), B = seat('bb'.repeat(32), 600_000);
  await A.a.read(); await B.a.read();
  A.at(1_010_000); B.at(1_010_000);
  const wa = await A.a.wordForSource(r), wb = await B.a.wordForSource(r);
  console.log(`seat A (read the opening): ${wa ? r.outcomes[wa.body.outcome] : 'nothing'}; seat B (first read 600 s in): ${wb ? r.outcomes[wb.body.outcome] : 'nothing'}`);
  assert.ok(wa, 'the seat that read the opening signs');
  assert.ok(wb === null || wb.body.outcome === wa.body.outcome,
    `an honest drawn seat signed "${wb && r.outcomes[wb.body.outcome]}" against a start it read 600 s after the window opened, where the seats that read the opening sign "${r.outcomes[wa.body.outcome]}": honest seats split, and two colluding drawn seats choose the outcome (or VOID)`);
});
