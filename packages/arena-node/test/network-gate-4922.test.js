// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkRuleSwitches } from '../src/server.js';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const overrides = {
  ARENA_DRAIN_MS: '1',
  ARENA_DRAINING: 'test',
  ARENA_DUTY_DAY_MS: '1',
  ARENA_REGTEST_DONATION_SET: 'keys',
  ARENA_REGTEST_EXTRA_DONATION_SET: 'test',
  ARENA_CENSUS_KEY_FIRST_HEIGHT: 'off',
  ARENA_CENSUS_KEY_0: 'test',
  ARENA_BOND_MIN_GUARDIAN: '1',
  ARENA_BOND_LOCK_HEIGHT: '1',
  ARENA_TEST_SEATING_HOLD: '1',
  ARENA_HOSTING_PROBE_BYTES: '1',
  ARENA_SERVED_FILE_VERSION_IN_FORCE: '1',
  ARENA_PAGE_CHECK_EACH_OPERATOR: '1',
  ARENA_PAGE_CHECK_PUBLISHERS: 'test',
  ARENA_RELEASE_VERSION: '1',
  ARENA_DEVNET_FOREIGN_FILE: 'test',
  ARENA_SEEN_REACH: '0',
  ARENA_DKG_QUALIFIED: '0',
  ARENA_REACH_ALLOW_PRIVATE: '1',
  ARENA_DUP_DROP: '1',
  ARENA_HANDOUTS_LOOSE_CEILING: '8',
  ARENA_HANDOUTS_UNENTERED_MAX: '4',
  ARENA_HANDOUT_ENTRY_GRACE_MS: '0',
  ARENA_UNENTERED_GRACE_MS: '1',
  ARENA_NO_ENTRY_SETTLE_WAIT_MS: '1',
  ARENA_ENTRY_CLOSE_GRACE_MS: '1',
  ARENA_SILENT_AFTER_MS: '1000',
  ARENA_KEY_EPOCH_SHORT_MS: '1',
  ARENA_ALARM_CONFIRM_SEATS: '1',
  ARENA_CONTRIBUTION_MAIN: '1',
  ARENA_LNURL_LOCAL: '1',
  ARENA_LNURL_LOCAL_HOSTS: 'local.invalid',
  ARENA_LOWEST_BOND_MIN_SATS: '1',
  ARENA_LOCAL_SEATS: '1',
  ARENA_CALL_MS: '8000',
  ARENA_SERIES_EVERY_MS: '1000',
  ARENA_BLOCK_REST_MS: '1000',
  ARENA_FIRST_PULL_MS: '1000',
};

for (const [name, value] of Object.entries(overrides)) {
  test(`${name} is confined to test networks`, () => {
    for (const network of ['testnet4', 'mainnet', '', 'unknown']) {
      const env = { ARENA_DONATION_NETWORK: network, [name]: value };
      assert.throws(() => checkRuleSwitches(env), new RegExp(name));
      assert.doesNotThrow(() => checkRuleSwitches({ ...env, [name]: '' }));
    }
    for (const network of ['regtest', 'devnet']) {
      const env = { ARENA_DONATION_NETWORK: network, [name]: value };
      assert.doesNotThrow(() => checkRuleSwitches(env));
      assert.throws(() => checkRuleSwitches(env, 'bitcoin-testnet4'), new RegExp(name));
    }
  });
}

// ARENA_FUNDING_SCHEDULE=short is the live funding proof's 1-block signal on the throwaway T federation, which runs on testnet4 (spec 27A):
// taken on testnet4, refused on mainnet and an unnamed or unknown network
test('ARENA_FUNDING_SCHEDULE is taken on test networks and testnet4, refused on mainnet', () => {
  const name = 'ARENA_FUNDING_SCHEDULE';
  for (const network of ['mainnet', '', 'unknown']) {
    assert.throws(() => checkRuleSwitches({ ARENA_DONATION_NETWORK: network, [name]: 'short' }), new RegExp(name));
    assert.doesNotThrow(() => checkRuleSwitches({ ARENA_DONATION_NETWORK: network, [name]: '' }));
  }
  assert.throws(() => checkRuleSwitches({ ARENA_DONATION_NETWORK: 'regtest', [name]: 'short' }, 'bitcoin-mainnet'), new RegExp(name));
  for (const network of ['regtest', 'devnet', 'testnet4']) assert.doesNotThrow(() => checkRuleSwitches({ ARENA_DONATION_NETWORK: network, [name]: 'short' }));
  assert.doesNotThrow(() => checkRuleSwitches({ [name]: 'short' }, 'bitcoin-testnet4'));
});

// review of slot w2b: tools/run-testnet4-paid.mjs serves its seven seats in its own process, with no chain handed to serve() and no
// ARENA_DONATION_NETWORK, so serve()'s check was skipped there; the runner now checks before anything starts
test('the testnet4 paid runner refuses a rule switch before it starts, and a regtest run gets past the check', () => {
  const runner = fileURLToPath(new URL('../tools/run-testnet4-paid.mjs', import.meta.url));
  const run = (extra) => spawnSync(process.execPath, [runner], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extra }, encoding: 'utf8', timeout: 60000 });
  const refused = run({ ARENA_TN4_NETWORK: 'testnet4', ARENA_SEEN_REACH: '0' });
  assert.equal(refused.status, 2, refused.stderr);
  assert.match(refused.stderr, /ARENA_SEEN_REACH is for regtest or devnet only/);
  const unnamed = run({ ARENA_SEEN_REACH: '0' });   // no network named: the runner's testnet4 default
  assert.equal(unnamed.status, 2, unnamed.stderr);
  const regtest = run({ ARENA_TN4_NETWORK: 'regtest', ARENA_SEEN_REACH: '0' });
  assert.notEqual(regtest.status, 2, regtest.stderr);
  assert.doesNotMatch(regtest.stderr, /is for regtest or devnet only/);
});
