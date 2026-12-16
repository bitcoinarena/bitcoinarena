// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #4841 supersedes #4438 (1) on a shared address. At 1,000 unplayed rows only that address
// waits for a slot. Other addresses in its /24 can still open their first attempts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createOpr } from '../server/opr-service.mjs';
import { stubSim, candles48 } from './server-helpers.mjs';

test("a stranger's steady 100 throw-away first attempts a minute on a shared IPv4 only briefly delay players on that address", async () => {
  let t = Date.parse('2026-11-23T00:01:00Z');
  const opr = createOpr({ now: () => t, sim: stubSim, fetchCandles: async (d) => candles48(d), checkLevel: async () => ({ ok: true, seed: 7, tries: 1, hash: 'h' }),
    log: () => {}, cfg: { entrySats: 0 } });
  await opr.tick(); await opr.tick(); await opr.tick();
  const r = opr.currentRound();
  assert.equal(r.id, '2026-11-23');
  const shared = '198.51.100.23';
  const rows = opr.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE round = ? AND ip_key = ?');
  const key = () => randomBytes(32).toString('hex');
  const start = (player, ip) => opr.startAttempt(player, { round: r.id, ip });
  // One hour of fresh keys, one attempt every 600 ms, nothing submitted.
  for (let i = 1; i <= 6000; i++) {
    await start(key(), shared);
    if (i % 500 === 0) {
      const n = rows.get(r.id, shared).n;
      assert.ok(n <= 1000, `shared address has ${n} unplayed rows`);
      const neighbor = shared.replace(/\d+$/, String(i / 500));
      const other = await start(key(), neighbor);
      assert.ok(other.ok, other.why);
    }
    if (i < 6000) t += 600;
  }
  // With the address full, the same player can retry as soon as the oldest slot expires.
  const player = key();
  assert.equal(rows.get(r.id, shared).n, 1000);
  const refused = await start(player, shared);
  assert.equal(refused.code, 429);
  assert.ok(refused.retryAfterS > 0 && refused.retryAfterS <= 600);
  t += refused.retryAfterS * 1000;
  const retry = await start(player, shared);
  assert.ok(retry.ok, retry.why);
  assert.equal(rows.get(r.id, shared).n, 1000);
});
