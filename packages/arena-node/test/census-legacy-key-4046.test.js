// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Kanban #4046: #3964 moved a series round's kept census to a key carrying network, protocol, bond_min and depth. Every seat's store held its
// series' censuses under the key before it (`series:<id>:<view start>:<census height>:round:<block>`; seat 7: 772 rows), so the first start
// on the new key found none and derived every held series' census again - measured on the 2026-11-30 roll, 20-30 min at ~100 % CPU per seat.
// Safe behaviour: a held series round takes a row kept under the old key when (and only when) its root is the round's own census_root, keeps
// it under the new key, and derives nothing; a row under the old key with another root (a posted contract's, #3964) is never taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { advertId } from '../../arena-protocol/src/advert.js';
import { chainOf as minedChain } from '../../arena-protocol/tools/chainview.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { Roster, censusOfView, censusReplacer } from '../src/roster.js';
import { keyFor, bondFor } from './curve.js';
import { contractFor } from './window-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const HEIGHT = 900000;
const FIRST = HEIGHT - 30;
const advertFor = (n) => ({
  nodePubkey: keyFor(n), operatorId: `op-${n}`, protocolVersions: [19],
  hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], endpoint: `ws://node${n}`, region: 'eu-west', capacityClass: 1,
  softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0,
  bondTxid: new Uint8Array(32), bondVout: 0, bondScriptTemplateVersion: 1,
  payoutPubkey: schnorr.getPublicKey(b32(0x30 + n)), guardianOf: [], timestamp: 1000n,
});
const signedBond = (n, value) => {
  const a = advertFor(n);
  return bondTransaction(a, { previousTxid: b32(0xa0 + n), previousVout: 0, outputKey: bondFor(keyFor(n)), value, signature: schnorr.sign(advertId(a), b32(n)) });
};
const honest = [0x11, 0x12, 0x13, 0x14, 0x15];
const big = [0x21, 0x22, 0x23];
const blocks = [];
for (let h = FIRST; h <= HEIGHT + 2; h++)
  blocks.push({ transactions: h === HEIGHT - 25 ? [...honest.map((n) => signedBond(n, 60000)), ...big.map((n) => signedBond(n, 200000))] : [] });
const VIEW = minedChain(blocks, FIRST);
// THE SAME CHAIN WITH ITS TRANSACTIONS UNREAD: every header (so every block hash) as in VIEW, but a census derived from it has no bond in it -
// a round asked on it is answered from a kept census or refused ("the chain gives ..."), never from a derivation that matches
const BARE = { firstHeight: FIRST, blocks: VIEW.blocks.map((b) => ({ header: b.header, transactions: [] })) };
const atCensus = toHex(blockHashOf(VIEW.blocks[HEIGHT - FIRST].header));

// the store's census_kept as a map (store.js), with the SQL roster.js sends
const keptStore = () => {
  const rows = new Map();
  return {
    rows,
    prepare: (sql) => ({
      get: (key) => (/FROM census_kept/.test(sql) && rows.has(key) ? { body: rows.get(key) } : undefined),
      run: (key, body) => { if (/INTO census_kept/.test(sql)) rows.set(key, body); return { changes: 1 }; },
      all: () => [],
    }),
  };
};
const seriesRound = (seriesByte, bondMinSats = 50000n) => {
  const base = { ...contractFor([...honest, ...big].map(keyFor)), protocolVersion: 19, gameId: NEXTBLOCK_GAME_ID, censusHeight: HEIGHT,
    censusConfirmations: 6, bondMinSats, seriesId: b32(seriesByte), roundIndex: 7 };
  const census = censusOfView(VIEW, base);
  assert.equal(census.ok, true, census.why);
  return { contract: { ...base, censusRoot: census.root }, census };
};
const oldKey = (c) => `series:${toHex(c.seriesId)}:${FIRST}:${c.censusHeight}:round:${atCensus}`;
const rosterOn = (db, held, view) => {
  const byId = new Map(held.map((c) => [toHex(roundIdOf(c)), c]));
  return new Roster({ contractOf: (rid) => byId.get(toHex(rid)) || null, get: () => null, openCount: 1, db }, { chainFor: () => view });
};

test('#4046: a held series round\'s census kept under the key before #3964 is read back, kept under the new key, nothing derived', () => {
  const { contract, census } = seriesRound(0x5e);
  const db = keptStore();
  db.rows.set(oldKey(contract), JSON.stringify(census, censusReplacer));
  const roster = rosterOn(db, [contract], BARE);
  const got = roster.censusFor(roundIdOf(contract));
  assert.equal(got.ok, true, `the round kept under the old key was answered: ${got.why}`);
  assert.equal(toHex(got.root), toHex(contract.censusRoot));
  assert.equal(got.entries.length, 8);
  const newKeys = [...db.rows.keys()].filter((k) => k !== oldKey(contract));
  assert.equal(newKeys.length, 1, 'kept under the new key once');
  assert.match(newKeys[0], new RegExp(`^series:${toHex(contract.seriesId)}:[0-9a-f]*:19:50000:6:${FIRST}:${HEIGHT}:round:${atCensus}$`));
  // a restart: a new roster on the same store, the old row no longer needed
  db.rows.delete(oldKey(contract));
  const again = rosterOn(db, [contract], BARE).censusFor(roundIdOf(contract));
  assert.equal(again.ok, true, again.why);
});

test('#4046: a row under the old key naming another root (a posted contract\'s census, #3964) is not taken for a held round', () => {
  const { contract } = seriesRound(0x5e);
  const { census: forged } = seriesRound(0x5e, 150000n);            // the 3 big bonds only
  assert.equal(forged.entries.length, 3);
  const db = keptStore();
  db.rows.set(oldKey(contract), JSON.stringify(forged, censusReplacer));
  // on the bare view nothing can be derived: the forged row must not stand in for it
  const bare = rosterOn(db, [contract], BARE).censusFor(roundIdOf(contract));
  assert.equal(bare.ok, false, 'the forged row was taken');
  // on the real view the round's own census is derived
  const real = rosterOn(db, [contract], VIEW).censusFor(roundIdOf(contract));
  assert.equal(real.ok, true, real.why);
  assert.equal(real.entries.length, 8);
  assert.equal(toHex(real.root), toHex(contract.censusRoot));
});

test('#4046 warm-up: a restarted seat holding 60 series kept under the old key answers every series round from its store, fast', () => {
  const held = [], db = keptStore();
  for (let s = 0; s < 60; s++) {
    const { contract, census } = seriesRound(0x40 + s);
    held.push(contract);
    db.rows.set(oldKey(contract), JSON.stringify(census, censusReplacer));
  }
  // what one derivation costs here, on the real view (a fresh roster, nothing kept)
  const t0 = process.hrtime.bigint();
  for (const c of held.slice(0, 5)) assert.equal(rosterOn(keptStore(), [c], VIEW).censusFor(roundIdOf(c)).ok, true);
  const perDerive = Number(process.hrtime.bigint() - t0) / 5e6;
  const roster = rosterOn(db, held, BARE);
  const t1 = process.hrtime.bigint();
  let ok = 0;
  for (const c of held) if (roster.censusFor(roundIdOf(c)).ok) ok++;
  const ms = Number(process.hrtime.bigint() - t1) / 1e6;
  console.log(`  warm-up: ${ok} of ${held.length} series answered from the store in ${ms.toFixed(1)} ms (one derivation here ${perDerive.toFixed(2)} ms)`);
  assert.equal(ok, held.length, 'every held series answered without a derivation');
  assert.ok(ms < Math.max(1000, perDerive * held.length), `warm-up took ${ms} ms`);
});
