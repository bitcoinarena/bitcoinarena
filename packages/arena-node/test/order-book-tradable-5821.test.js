// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5821: the scan for new tradable orders runs on every batch proposal. It reads the round's stake locks and reaches each entry by
// its id, so entries without a lock cost it nothing. Read from the query plan, not from a clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { OrderBook } from '../src/order-batch.js';
import { encodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { YES } from '../../arena-protocol/src/order-book.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const id = (n) => new Uint8Array(32).fill(n);
const here = id(0xa1), elsewhere = id(0xa2);

const order = (roundId) => encodeEntryContract({
  roundId, playerPubkey: id(1), sessionPubkey: id(2), stakeCommitment: id(3), stakeMsat: 10_000n, feeMsat: 100n, donationMsat: 0n,
  joinTick: 0, worldSecret: id(0), vssSharesRef: id(4), stakePoint: new Uint8Array(33).fill(2), feePreimage: id(6),
  stakeLockOutpoint: { txid: id(7), outIdx: 0n }, feeLockOutpoint: { txid: id(8), outIdx: 1n },
  claimKeyAttestationRef: id(9), pick: YES, limitPrice: 50000, orderExpiryMs: 0n,
});

// every plan step that reads `table`, whatever the statement calls it and whichever of its indexes it uses
const stepsOn = (db, table, sql, plan) => {
  const aliases = [...sql.matchAll(new RegExp(String.raw`\b(?:FROM|JOIN)\s+${table}\s+(?:AS\s+)?(\w+)`, 'gi'))].map((m) => m[1]);
  const indexes = db.prepare('SELECT name FROM pragma_index_list(?)').all(table).map((r) => r.name);
  const reads = new RegExp(String.raw`^(?:SCAN|SEARCH) (?:${[table, ...aliases].join('|')})\b|\bINDEX (?:${indexes.join('|')})\b`, 'i');
  return plan.filter((step) => reads.test(step));
};

test('a batch proposal books the tradable orders in entry id order, reading each entry by its id from the round\'s stake locks', () => {
  const db = openStore(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  const putEntry = db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)');
  const putLock = db.prepare("INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, '{}', 'c', 1)");
  const putOrder = db.prepare("INSERT INTO market_orders (order_id, round_id, body, received_ms, batch) VALUES (?, ?, '', 1, ?)");
  const add = (n, { entryIn = here, lockIn = here } = {}) => {
    putEntry.run(id(n), entryIn, order(entryIn));
    if (lockIn) putLock.run(id(n), lockIn, `lock${n}`);
    return toHex(id(n));
  };
  const fresh = [add(0x59), add(0x57), add(0x55), add(0x53)];
  const waiting = add(0x41), batched = add(0x40);
  putOrder.run(waiting, here, null);
  putOrder.run(batched, here, 0);
  db.prepare('INSERT INTO market_cancels (entry_id, round_id, signature, received_ms) VALUES (?, ?, ?, 1)').run(id(0x30), here, id(0));
  add(0x30);
  for (const n of [0x20, 0x21, 0x22]) add(n, { lockIn: null });
  add(0x10, { entryIn: elsewhere });
  add(0x11, { lockIn: elsewhere });
  const book = new OrderBook({ db, get: () => null, pubkey: id(0xb1), identity: { secret: id(0xb2) },
    stakeLock: () => ({ verifiedMs: 1 }), feeLock: () => ({ verifiedMs: 1 }) }, { plugins: [] });
  const statements = [];
  const { prepare } = db;
  db.prepare = (sql) => { statements.push(sql); return prepare(sql); };

  const proposal = book.proposal(here, 1);

  db.prepare = prepare;
  assert.deepEqual(proposal.orders, [waiting, ...fresh].sort());
  const booked = db.prepare('SELECT order_id FROM market_orders ORDER BY rowid').all().map((r) => r.order_id);
  assert.deepEqual(booked, [waiting, batched, ...[...fresh].sort()]);
  const onEntries = statements.filter((sql) => /\bentries\b/i.test(sql));
  assert.ok(onEntries.length, 'the proposal read no entries: no plan was checked');
  for (const sql of onEntries) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail);
    const locks = stepsOn(db, 'stake_locks', sql, plan), entries = stepsOn(db, 'entries', sql, plan);
    assert.deepEqual({
      locksByRound: locks.map((step) => step.endsWith('(round_id=?)')),
      entriesById: entries.map((step) => step.endsWith('(entry_id=?)')),
      locksFirst: plan.indexOf(locks[0]) < plan.indexOf(entries[0]),
    }, { locksByRound: [true], entriesById: [true], locksFirst: true }, plan.join('\n'));
  }
});
