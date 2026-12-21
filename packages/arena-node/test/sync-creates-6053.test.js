// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6053 (live 2026-12-21): 20 new wallet records a day per address were used up, every seat refused the next new wallet for 14 h.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { syncCreatesPerDay } from '../src/sync-service.js';

test('testnet4 takes 500 a day, another network 20, the operator\'s own number wins', () => {
  assert.equal(syncCreatesPerDay(undefined, 'testnet4'), 500);
  assert.equal(syncCreatesPerDay('', undefined), 20);
  assert.equal(syncCreatesPerDay('50', 'testnet4'), 50);
  for (const bad of ['0', '-3', 'many', '1.5']) assert.throws(() => syncCreatesPerDay(bad, 'testnet4'), /ARENA_SYNC_CREATES_PER_DAY/);
});
test('the node hands it to the service under the name the server reads', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8'), server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  assert.match(main, /limits: \{ createsPerAddressDay: syncCreatesPerDay\(process\.env\.ARENA_SYNC_CREATES_PER_DAY, process\.env\.ARENA_DONATION_NETWORK\) \}/);
  assert.match(server, /createSyncService\(\{[^;]*\.\.\.\(sync\.limits \|\| \{\}\)/);
});
