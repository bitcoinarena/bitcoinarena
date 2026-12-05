// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92 outsider-faucet 2: FIX DOES NOT HOLD (#3860) WITH THREE NETWORKS. #3860 bounds one IPv6 /48 or IPv4 /24 at 1/PLAYER_NET_HOUR_SHARE (a third) of
// PLAYER_HOUR_CAP_SATS, but the hour keeps nothing for networks not seen this hour (the day has #2827's new-network reserve, the hour has none). A stranger
// with three IPv4 /24s (two addresses each, accounts cost nothing) asks 3 x 222 welcomes in the first minutes of each hour and takes the whole 2,000,000 sat
// hour; every honest new player from any other network is refused "the faucet gave all it gives this hour" for the rest of that hour - hour after hour.
// Safe: after three strangers' networks, a new player from a fourth network is still paid in the same hour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { playerGrantDecide, DAY_MS, PLAYER_HOUR_CAP_SATS } from '../src/faucet.js';

test('wf1489-q92-2 players faucet: three networks do not take the whole hour of welcome sats', () => {
  const day0 = Math.floor(Date.UTC(2026, 11, 4) / DAY_MS) * DAY_MS;
  const book = { players: [], unsure: [] };
  const honest = [], took = [];
  const ips = ['198.51.100.1', '198.51.100.2', '203.0.113.1', '203.0.113.2', '198.18.0.1', '198.18.0.2'];   // three /24s
  for (let hour = 0; hour < 2; hour++) {
    let n = 0;
    for (let s = 0; s < 900; s++) {
      const nowMs = day0 + hour * 3600000 + s * 1000, ip = ips[s % ips.length], account = randomBytes(32).toString('hex');
      const d = playerGrantDecide({ kind: 'welcome', account, ip, invoiceSats: 3000, nowMs }, book);
      if (d.ok) { book.players.push({ account, kind: 'welcome', ip, sats: d.grant.invoiceSats, atMs: nowMs }); n += d.grant.invoiceSats; }
    }
    took.push(n);
    for (let i = 1; i <= 3; i++) {
      const account = randomBytes(32).toString('hex'), ip = `192.0.${hour * 10 + i}.77`, nowMs = day0 + hour * 3600000 + 30 * 60000 + i * 60000;
      const d = playerGrantDecide({ kind: 'welcome', account, ip, invoiceSats: 3000, nowMs }, book);
      if (d.ok) book.players.push({ account, kind: 'welcome', ip, sats: d.grant.invoiceSats, atMs: nowMs });
      honest.push(d.ok ? 'paid' : d.why);
    }
  }
  console.log(`  MEASURED three /24s took ${JSON.stringify(took)} sat (hour cap ${PLAYER_HOUR_CAP_SATS}) in the first 15 min of hours 0 and 1; six honest players from other networks at :31-:33: ${JSON.stringify(honest)}`);
  assert.deepEqual(honest, Array(6).fill('paid'), 'an honest new player from a fourth network is paid in the same hour');
});
