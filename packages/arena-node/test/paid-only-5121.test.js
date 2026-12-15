// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO FREE SERIES BUT THE DAY ROUND (kanban #5121, owner playtest 2026-12-15: "Tu alle free rounds raus" - RPS, Next Block and Up/Down post
// paid tables only; the Orange Pill Run, a day round, stays free): a template shape's stake 0 is skipped unless the shape is a day round, a
// template day drops a free stake it is handed, and a legacy day's table whose stake comes out 0 is not posted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { DUTY_KIND } from '../../arena-protocol/src/manifest-info.js';
import * as guard from '../src/duty-guard.js';

const MAINNETISH = new Uint8Array(32).fill(7);
const census = (n, bond = 100_000_000n) => Array.from({ length: n }, (_, i) => ({ pubkey: new Uint8Array(32).fill(0x10 + i), bondSats: bond,
  roles: ['game', 'verify', 'settlement'], hostedGames: [], advert: { protocolVersions: [27, 33, 40] } }));

test('kanban #5121: a series or table shape posts no stake 0 - on a test network as on any other; a day round keeps its free stake', () => {
  const series = { kind: DUTY_KIND.SERIES, roundMs: 90000n, entryMs: 45000n, stakesSat: [0n, 100n], perDay: 960 };
  const table = { kind: DUTY_KIND.TABLE_GRID, roundMs: 60000n, entryMs: 80000n, players: 2, stakesSat: [0n, 100n], perDay: 1440 };
  const day = { kind: DUTY_KIND.DAY, runTicks: 600, stakesSat: [0n] };
  for (const networkId of [NETWORK_ID_TESTNET4, MAINNETISH]) {
    for (const shape of [series, table]) {
      const st = guard.templateStakes(shape, { entries: census(16), networkId });
      assert.deepEqual(st.stakesSat, [100n]);
      assert.equal(st.skipped.length, 1);
      assert.equal(st.skipped[0].stakeSat, '0');
      assert.match(st.skipped[0].why, /free/);
    }
    assert.deepEqual(guard.templateStakes(day, { entries: census(16), networkId }).stakesSat, [0n], 'the Orange Pill Run stays free');
  }
  // a shape of stake 0 alone posts nothing
  assert.deepEqual(guard.templateStakes({ ...series, stakesSat: [0n] }, { entries: census(16), networkId: NETWORK_ID_TESTNET4 }).stakesSat, []);
});

test('kanban #5121: paidTables drops every table whose stake comes out 0 - its own, else the fields\', else the kind\'s, else the contract\'s', () => {
  const t = (s) => (s === undefined ? { federationId: 1 } : { federationId: 1, stakeMsat: s });
  // a template's tables: their own stakes
  let p = guard.paidTables({ tableFields: [t(0n), t(100000n), t(0n), t(100000n)] }, 100000n);
  assert.deepEqual(p.kind.tableFields.map((x) => x.stakeMsat), [100000n, 100000n]);
  assert.equal(p.dropped, 2);
  // a legacy day: per({}) tables, the stake the contract's (100 sat: kept) or 0 (dropped)
  p = guard.paidTables({ tableFields: [t(), t()] }, 100000n);
  assert.deepEqual([p.kind.tableFields.length, p.dropped], [2, 0]);
  p = guard.paidTables({ tableFields: [t(), t()] }, 0n);
  assert.deepEqual([p.kind.tableFields.length, p.dropped], [0, 2]);
  // the kind's or the fields' stake is over the contract's
  assert.equal(guard.paidTables({ tableFields: [t()], stakeMsat: 0n }, 100000n).dropped, 1);
  assert.equal(guard.paidTables({ tableFields: [t()], fields: { stakeMsat: 5000n } }, 0n).dropped, 0);
  // no table list: the one table the grid builds
  assert.equal(guard.paidTables({}, 0n).dropped, 1);
  assert.equal(guard.paidTables({}, 0n).kind.tableFields.length, 0);
  assert.equal(guard.paidTables({}, 1000n).dropped, 0);
});
