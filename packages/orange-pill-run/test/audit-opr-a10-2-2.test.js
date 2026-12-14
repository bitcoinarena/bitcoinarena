// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit opr a10-2-2 (find-only), gap in #3755 (and #3598): the #3755 fix counts an address's never-played first attempts over the last
// ipUnplayedWindowMs (one minute) only, so a BURST of 100 no longer locks a shared IPv4 for the round. But a stranger who keeps the rate up -
// 100 POST /attempt a minute from fresh keys (one every 0.6 s, nothing ever submitted) - keeps the count at 100 for as long as it sends, and
// every other player on that address is refused its first attempt ("this address opened all the attempts it may in this round") the whole
// time. The #3598 row bound goes with it: the address keeps 100 new attempt rows a minute, 144,000 a daily round.
// The safe behaviour: a player who opened no attempt of the round is not kept out by other keys' throw-away attempts, also while they go on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48 } from './server-helpers.mjs';

test("a stranger's steady 100 throw-away first attempts a minute on a shared IPv4 do not keep the address's honest players out of the daily round", async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0 } });   // the defaults: free daily rounds, 5 attempts, ipAttemptsShare 2, ipUnplayedShare 10, ipUnplayedWindowMs 60 s
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23');
  const shared = '198.51.100.23';
  let opened = 0, tries = 0, refused = 0, why = null;
  // 60 minutes of the stranger's steady stream: one fresh key's POST /attempt every 600 ms (100 a minute), never submitted
  for (let i = 0; i < 6000; i++) {
    const s = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: shared });
    if (s.ok) opened++;
    // an honest player on the same address (a fresh key, its first attempt) tries every 5 minutes after the first one
    if (i >= 100 && i % 500 === 0) {
      tries++;
      const h = await opr.startAttempt(randomBytes(32).toString('hex'), { round: r.id, ip: shared });
      if (!h.ok) { refused++; why = h.why; }
    }
    t += 600;
  }
  const rows = opr.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND ip_key = ?').get(r.id, shared).n;
  assert.equal(refused, 0, `while a stranger keeps sending 100 throw-away first attempts a minute from fresh keys (${opened} opened in 60 min, ${rows} attempt rows of one IPv4), ${refused} of ${tries} honest players' first attempts on that address were refused: "${why}"`);
});
