// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A RESTARTED SEAT TAKES ITS HELD BEACONS BACK FROM ITS STORE, CHECKED AGAINST THE CHAIN (kanban #6008).
//
// Measured 2026-12-20 on a seat store copy: in the first 2.7 min after a start the chain proxy counted ~364k getblockheader and ~381k
// getblockhash of ~836k calls - each round whose beacon is behind the tip window read up to 2016 headers again, once per committee time,
// while the rounds being drawn waited for the same bitcoind. Kept in the store, a beacon costs one getblockhash after a restart; a block
// the chain replaced, or a tip no longer the round's depth past it, is never answered from the store.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { chainBeacon, storeBeaconKeep } from '../src/beacon-source.js';
import { openStore } from '../src/store.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { hash256, blockHashOf } from '../../arena-protocol/src/chain.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = Math.floor(Date.now() / 1000);
const display = (h) => toHex(Uint8Array.from(blockHashOf(h)).reverse());

function chainNode({ blocks = 600 } = {}) {
  const headers = [];
  let previous = new Uint8Array(32);
  for (let i = 0; i < blocks; i++) {
    const { header } = blockOf(hash256, [b32((i % 250) + 1)], { previous, time: NOW + (i - 20) * 600 });
    headers.push(header);
    previous = blockHashOf(header);
  }
  const counts = new Map();
  const call = async (method, params = []) => {
    counts.set(method, (counts.get(method) || 0) + 1);
    if (node.down) throw new Error('The operation was aborted due to timeout');
    if (method === 'getblockcount') return headers.length - 1;
    if (method === 'getblockhash') return display(headers[params[0]]);
    if (method === 'getblockheader') return toHex(headers[headers.findIndex((h) => display(h) === params[0])]);
    throw new Error('this node was asked ' + method);
  };
  const node = { headers, call, counts, down: false, reads: () => (counts.get('getblockheader') || 0) };
  return node;
}
// a round whose beacon (~height 100) is far below the 64-header tip window: found by the read from its census height
const contract = () => ({ networkId: NETWORK_ID_REGTEST, committeeTimeMs: BigInt(NOW + 80 * 600) * 1000n, censusConfirmations: 6,
  censusHeight: 90, censusRoot: b32(2), randomnessRule: 'bitcoin-block-hash' });

test('#6008: a beacon found before a restart is answered after it from the store, with no header range read again', async () => {
  const db = openStore(':memory:');
  const node = chainNode();
  const c = contract();
  const first = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(first.ok, true, first.why);
  const readFirst = node.reads();
  assert.ok(readFirst > 400, `the first read walks the headers from the census height (${readFirst} headers)`);

  // the restart: a new reader on the same store
  node.counts.clear();
  const after = chainBeacon({ call: node.call, keep: storeBeaconKeep(db) });
  const again = await after.refresh(c);
  assert.equal(again.ok, true, again.why);
  assert.equal(again.height, first.height);
  assert.equal(toHex(again.hash), toHex(first.hash));
  assert.equal(again.timeMs, first.timeMs);
  assert.equal(again.depth, node.headers.length - first.height);
  const whole = beaconFromChain(c, { headers: node.headers, firstHeight: 0 });
  assert.equal(toHex(again.hash), toHex(whole.hash), 'the kept beacon is the block the whole chain names');
  console.log(`  headers read: ${readFirst} before the restart, ${node.reads()} after it (tip window ${64})`);
  assert.ok(node.reads() <= 64, `after the restart only the tip window is read, not the range again (${node.reads()} headers)`);
  assert.deepEqual(after.for({ contract: c }).hash, first.hash);
});

test('#6008: a kept beacon whose block the chain replaced is dropped and the chain\'s block is read', async () => {
  const db = openStore(':memory:');
  const node = chainNode();
  const c = contract();
  const first = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(first.ok, true, first.why);
  // the chain reorganises from two blocks below the beacon (while the seat was down)
  const from = first.height - 2;
  let previous = blockHashOf(node.headers[from - 1]);
  const length = node.headers.length;
  node.headers.length = from;
  for (let i = from; i < length + 1; i++) {
    const { header } = blockOf(hash256, [b32(251)], { previous, time: NOW + (i - 20) * 600 + 1 });
    node.headers.push(header);
    previous = blockHashOf(header);
  }
  const again = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(again.ok, true, again.why);
  const whole = beaconFromChain(c, { headers: node.headers, firstHeight: 0 });
  assert.equal(toHex(again.hash), toHex(whole.hash), 'the chain\'s own block, not the kept one');
  assert.notEqual(toHex(again.hash), toHex(first.hash));
  assert.equal(toHex(storeBeaconKeep(db).get(`${c.committeeTimeMs}:${c.censusConfirmations}`).hash), toHex(whole.hash), 'the store holds the new block');
});

test('#6008: a tip below the round\'s depth past the kept beacon is not answered from the store', async () => {
  const db = openStore(':memory:');
  const node = chainNode();
  const c = contract();
  const first = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(first.ok, true, first.why);
  node.headers.length = first.height + 3;           // only 3 deep now: the round asks 6
  const again = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(again.ok, false, 'a beacon that shallow is not answered');
});

test('#6008: a chain that does not answer keeps the kept beacon for the next read; nothing is answered meanwhile', async () => {
  const db = openStore(':memory:');
  const node = chainNode();
  const c = contract();
  await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  node.down = true;
  await assert.rejects(chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c), /timeout/);
  assert.ok(storeBeaconKeep(db).get(`${c.committeeTimeMs}:${c.censusConfirmations}`), 'a failed read is no reorg: the row stays');
  node.down = false;
  const back = await chainBeacon({ call: node.call, keep: storeBeaconKeep(db) }).refresh(c);
  assert.equal(back.ok, true, back.why);
});

test('#6008: kept rows live in census_kept under their own prefix and old ones are let go', () => {
  const db = openStore(':memory:');
  let t = Date.now();
  const keep = storeBeaconKeep(db, { days: 8, now: () => t });
  keep.put('1:6', { height: 5, hash: b32(1), timeMs: 7n });
  t += 9 * 86400000;
  keep.put('2:6', { height: 6, hash: b32(2), timeMs: 8n });
  const keys = db.prepare("SELECT key FROM census_kept ORDER BY key").all().map((r) => r.key);
  assert.deepEqual(keys, ['beacon:2:6'], 'a row not written for 8 days went at the next write');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM census_kept WHERE key LIKE 'chain:%'").get().n, 0, 'no row the census prune counts as its own');
});
