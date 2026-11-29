// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Regtest/devnet network constants and comments (kanban #3907):
// (a) mainnet and testnet4 notice_period match genesis; regtest keeps 144 in its frozen genesis bytes (NETWORK_ID_REGTEST)
//     while reading §27A.6's 10 blocks at runtime (NOTICE_BLOCKS).
// (b) a devnet runs on NETWORK_ID_REGTEST (networkOf -> 'regtest'), so stallsOut reads STALL_HEIGHT.regtest = 0; and
//     censusKeyFirstHeight accepts 'devnet' (-> 'regtest') and 'testnet' (-> 'testnet4') without changing frozen *_HEIGHT switches (#3929).
// (c) RESERVES_VERSION (11) is spoken in SUPPORTED_PROTOCOL_VERSIONS and reserves.js's header comment matches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTICE_BLOCKS } from '../src/bond-min-notice.js';
import {
  CENSUS_KEY_FIRST_HEIGHT, TESTNET4_CENSUS_KEY_FIRST_HEIGHT,
  censusKeyFirstHeight, computeNetworkId, genesisFor, mainnetGenesis,
} from '../src/genesis.js';
import {
  AUTHORITY_PUBKEY_REGTEST, NETWORK_ID_REGTEST, RECOVERY_PUBKEY_REGTEST,
} from '../src/genesis-ids.js';
import { toHex } from '../src/hash.js';
import {
  networkOf, RESERVES_VERSION, STALL_VERSION, SUPPORTED_PROTOCOL_VERSIONS, TWO_ZERO_VERSION,
} from '../src/constants.js';
import { STALL_HEIGHT, settlementNotesCount, stallsOut } from '../src/stall.js';
import { paysReserves } from '../src/reserves.js';

const b32 = (n) => new Uint8Array(32).fill(n);

test('#3907 (a): notice_period matches genesis on mainnet and testnet4; regtest keeps 144 in NETWORK_ID_REGTEST and 10 at runtime', () => {
  const { genesis: main } = mainnetGenesis({
    bondMarker: b32(1),
    arbitrationKeys: Array.from({ length: 7 }, (_, i) => b32(10 + i)),
    authorityPubkey: b32(2),
    recoveryPubkey: b32(3),
    genesisSeriesStartMs: 1800000000000n,
    bondMinGuardianSats: 100_000n,
    censusKeyBondMinSats: 50_000n,
    genesisHeight: 900_000,
    censusKey0: {
      publicKey: b32(4),
      holders: Array.from({ length: 10 }, (_, i) => b32(30 + i)),
      threshold: 7,
    },
  });
  assert.equal(main.noticePeriod, NOTICE_BLOCKS.mainnet);
  assert.equal(genesisFor('testnet4').noticePeriod, NOTICE_BLOCKS.testnet4);

  const reg = genesisFor('regtest');
  assert.equal(reg.noticePeriod, 144, 'regtest genesis bytes stay pinned at 144 so NETWORK_ID_REGTEST does not move');
  assert.equal(
    toHex(computeNetworkId({ genesis: reg, authorityPubkey: AUTHORITY_PUBKEY_REGTEST, recoveryPubkey: RECOVERY_PUBKEY_REGTEST })),
    toHex(NETWORK_ID_REGTEST),
  );
  assert.equal(networkOf(NETWORK_ID_REGTEST), 'regtest');
  assert.equal(NOTICE_BLOCKS[networkOf(NETWORK_ID_REGTEST)], 10, 'runtime regtest/devnet notice_period follows §27A.6 table (10 blocks)');
});

test('#3907 (b): devnet resolves to regtest for censusKeyFirstHeight and stallsOut without mutating frozen *_HEIGHT constants', () => {
  assert.equal(CENSUS_KEY_FIRST_HEIGHT.regtest, 0);
  assert.equal(censusKeyFirstHeight('regtest'), 0);
  assert.equal(censusKeyFirstHeight('devnet'), 0);
  assert.equal(censusKeyFirstHeight('testnet4'), TESTNET4_CENSUS_KEY_FIRST_HEIGHT);
  assert.equal(censusKeyFirstHeight('testnet'), TESTNET4_CENSUS_KEY_FIRST_HEIGHT);
  assert.equal(censusKeyFirstHeight('mainnet'), null);
  assert.equal(censusKeyFirstHeight('mainnet', { genesisHeight: 900_000 }), 900_000);
  assert.equal(censusKeyFirstHeight('unknown'), null);

  // A devnet uses NETWORK_ID_REGTEST, which networkOf resolves to 'regtest' -> STALL_HEIGHT.regtest (0).
  assert.equal(STALL_HEIGHT.regtest, 0);
  for (const protocolVersion of [STALL_VERSION, TWO_ZERO_VERSION]) {
    const c = { protocolVersion, networkId: NETWORK_ID_REGTEST, censusHeight: 0 };
    assert.equal(stallsOut(c), true, `stallsOut active at height 0 on regtest/devnet for v${protocolVersion}`);
    assert.equal(settlementNotesCount(c), true, `settlementNotesCount active at height 0 on regtest/devnet for v${protocolVersion}`);
  }
});

test('#3907 (c): RESERVES_VERSION 11 is spoken and reserves.js header comment reflects that', () => {
  assert.equal(RESERVES_VERSION, 11);
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(RESERVES_VERSION));
  assert.equal(paysReserves({ protocolVersion: RESERVES_VERSION, stakeMsat: 100_000n }), true);
  assert.equal(paysReserves({ protocolVersion: RESERVES_VERSION - 1, stakeMsat: 100_000n }), false);
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'reserves.js'), 'utf8');
  assert.doesNotMatch(src, /not in SUPPORTED_PROTOCOL_VERSIONS/);
});
