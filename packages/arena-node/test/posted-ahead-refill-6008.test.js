// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE POSTED-AHEAD REFILL RUNS IN SLICES, NOT AS ONE QUERY BEFORE THE SEAT LISTENS (kanban #6008).
//
// Measured 2026-12-20 on a seat store copy (967,114 rounds, 29,176 with no signer nodes): the start's one query for rounds with no signer
// nodes was 4.0-4.4 s of a 12.8 s start before listen. The refill reads rowid slices, each its own turn of the loop, newest first, and
// finds exactly the rounds the one query found.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { refillPostedAhead } from '../src/posted-ahead-refill.js';
import { openStore } from '../src/store.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { b32, contractFor } from './window-fixture.js';

const NOW = 1_800_000_000_000;

function storeWith(n) {
  const db = openStore(':memory:');
  const base = contractFor([b32(0x11), b32(0x22)], 0n, ['http://127.0.0.1:1']);
  const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  const sig = db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
  for (let i = 0; i < n; i++) {
    // committee times from 2 h past to 2 h ahead; every 3rd round has signer nodes
    const c = { ...base, committeeTimeMs: BigInt(NOW - 7_200_000 + i * Math.floor(14_400_000 / n)) };
    const bytes = encodeRoundContract(c);
    const rid = roundId(decodeRoundContract(bytes));
    ins.run(rid, bytes, NOW - 1000);
    if (i % 3 === 0) sig.run(rid, b32(0x11));
  }
  return db;
}
// the start's query before #6008, as server.js ran it
function oneQuery(db) {
  const out = new Set();
  for (const r of db.prepare('SELECT round_id, contract FROM rounds r WHERE NOT EXISTS (SELECT 1 FROM signer_nodes s WHERE s.round_id = r.round_id)').all()) {
    const c = decodeRoundContract(new Uint8Array(r.contract));
    if (BigInt(NOW) <= c.committeeTimeMs + 600000n) out.add(toHex(new Uint8Array(r.round_id)));
  }
  return out;
}

test('#6008: the refill finds exactly the rounds the one start query found, one slice per turn of the loop', async () => {
  const db = storeWith(900);
  const want = oneQuery(db);
  assert.ok(want.size > 100, `the case: rounds still awaiting their beacon (${want.size})`);
  const got = new Set();
  let turns = 0;
  const added = await refillPostedAhead(db, { now: () => NOW, add: (h) => got.add(h), rowids: 100, next: (fn) => { turns++; setImmediate(fn); } });
  assert.equal(added, want.size);
  assert.deepEqual([...got].sort(), [...want].sort(), 'the same rounds as the one query');
  assert.ok(turns >= 9, `read in slices, each its own turn (${turns} turns for 900 rowids, 100 a slice)`);
});

test('#6008: nothing is read before the refill\'s first turn, and a stopped refill reads no further', async () => {
  const db = storeWith(300);
  const got = new Set();
  let stop = false;
  const queued = [];
  const p = refillPostedAhead(db, { now: () => NOW, add: (h) => got.add(h), rowids: 100, next: (fn) => queued.push(fn), stopped: () => stop });
  assert.equal(got.size, 0, 'the call itself reads no round: the caller goes on (the server listens) first');
  queued.shift()();
  const afterOne = got.size;
  assert.ok(afterOne > 0, 'the first slice read the newest rowids');
  stop = true;
  queued.shift()();
  assert.equal(await p, afterOne);
  assert.equal(got.size, afterOne, 'a stopped refill reads nothing more');
});

test('#6008: a store with no rounds table answers 0 and says why', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const said = [];
  const n = await refillPostedAhead(new DatabaseSync(':memory:'), { now: () => NOW, add: () => {}, log: (s) => said.push(s) });
  assert.equal(n, 0);
  assert.match(said[0], /posted rounds not re-read at start/);
});
