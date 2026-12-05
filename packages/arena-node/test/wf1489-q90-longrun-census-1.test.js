// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-longrun-census-1 (long-running state): every POSTED contract (one seat's GET /served round, a market's source round, a season
// account's round - Roster#committeeFor `posted`) whose census_root matches what the chain gives is written to the store's census_kept table
// under a key carrying bond_min / depth / series id (roster.js keepCensus, INSERT OR REPLACE). Nothing ever prunes those rows: main.js
// removes only 'chain:%' rows older than 3 days. #3863 bounds such derivations to FOREIGN_DERIVE_MAX (8) a minute - that bounds CPU, not
// the disk: 8 a minute is 11,520 full census bodies a day, forever, from one lying seat that names bond_min 50000, 50001, 50002, ...
// (each the same real root, each a fresh round id). Safe behaviour: the census rows a foreign (not held) contract leaves in the store stay
// bounded over days of uptime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { chainOf as minedChain } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { Roster, censusOfView } from '../src/roster.js';
import { keyFor, bondFor } from './curve.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [19],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: schnorr.getPublicKey(b32(0x30 + n)), guardianOf: [], timestamp: 1000n,
});
const signedBond = (n, value) => {
  const a = advertFor(n);
  return bondTransaction(a, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value, signature: schnorr.sign(advertId(a), new Uint8Array(32).fill(n)) });
};

test('q90-longrun-census-1: posted contracts of rounds this seat does not hold do not fill census_kept without bound', () => {
  const nodes = [0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18];
  const blocks = [];
  for (let h = HEIGHT - 30; h <= HEIGHT + 2; h++) blocks.push({ transactions: h === HEIGHT - 25 ? nodes.map((n) => signedBond(n, 60000)) : [] });
  const view = minedChain(blocks, HEIGHT - 30);
  const base = { ...contractFor(nodes.map(keyFor)), protocolVersion: 19, gameId: NEXTBLOCK_GAME_ID, censusHeight: HEIGHT,
    censusConfirmations: 6, bondMinSats: 50000n };
  const real = censusOfView(view, base);
  assert.equal(real.ok, true, real.why);

  // the store's census_kept table as store.js declares it (key PRIMARY KEY, INSERT OR REPLACE), nothing else of the store
  const rows = new Map();
  const db = { prepare: (sql) => ({
    get: (key) => (/FROM census_kept/.test(sql) && rows.has(key) ? { body: rows.get(key) } : undefined),
    run: (...a) => { if (/INTO census_kept/.test(sql)) rows.set(a[0], a[1]); return { changes: 1 }; },
    all: () => [],
  }) };
  const round = { contractOf: () => null, get: () => null, openCount: 0, db };
  const roster = new Roster(round, { chainFor: () => view });

  // ONE LYING SEAT'S /served PULLS over simulated uptime: each round names one more sat of bond_min (same chain, same real root)
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  const POSTED = 600;                          // 75 minutes at #3863's 8 a minute; a day is 11,520
  try {
    for (let i = 0; i < POSTED; i++) {
      if (i && i % Roster.FOREIGN_DERIVE_MAX === 0) clock += Roster.FOREIGN_DERIVE_WINDOW_MS + 1;
      const posted = { ...base, bondMinSats: 50000n + BigInt(i), censusRoot: real.root };
      roster.committeeFor(roundIdOf(posted), 'settlement', { posted });
    }
  } finally { Date.now = realNow; }
  const bytes = [...rows.values()].reduce((n, b) => n + b.length, 0);
  console.log(`  ${POSTED} posted contracts of rounds not held -> ${rows.size} census_kept rows, ${bytes} bytes (8-node census); never pruned`);
  assert.ok(rows.size <= Roster.CENSUS_KEPT,
    `census_kept holds ${rows.size} rows (${bytes} bytes) written for rounds this seat does not hold - a day of one seat's /served pulls is ~11,520 such rows, none ever removed`);
});
