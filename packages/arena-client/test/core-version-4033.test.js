// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4033 (feedback #624's log, 2026-11-29): "blwp-lock-client panicked ... Unrecoverable decoding DatabaseValue as
// fedimint_client::db::OperationLogEntryV0" - a player wallet whose database held operation-log rows and no version row (0x50 fd00ff). Fedimint reads
// such a database as version 0 and runs its core migrations over it; migration 1 decodes each operation-log row as the 2024 format and panics on one
// with an outcome, and the page's lock client is dead until a reload (measured with the live lock client on the test machine: the panic, "RefCell already
// borrowed", the join never answers in 240 s; the same rows with the version row handed: joined in 3.6 s). The stores hand the version row with such a
// database; a whole database, an empty one and a database of no migrated row are handed as kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletStoreFor, lockStoreFor, walletSecretFor } from '../src/page-lock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';

// fedimint's DatabaseVersionKey(0xff) and the core version of the 0.12 lock client (4 migrations), as the live wallets hold them
const CORE_DB_VERSION_KEY = '50fd00ff', CORE_DB_VERSION = '04';
const storage = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, m }; };
const seed = new Uint8Array(32).fill(0x41), round = new Uint8Array(32).fill(0x42), lockSecret = new Uint8Array(32).fill(0x43);
// an operation-log row as the page's lock client writes it (OperationLogKey, then the entry with its outcome), and a note row of module 0
const OP_LOG = ['2c' + '34'.repeat(32), '066d696e747632fd0388' + '7b7d'.repeat(8)];
const NOTE = ['ff0000' + '12'.repeat(20), 'ab'.repeat(40)];
const wallet = (st) => walletStoreFor(st, TEST_FEDERATION_ID, walletSecretFor(seed, TEST_FEDERATION_ID));
const stores = [['player wallet', wallet], ['lock wallet', (st) => lockStoreFor(st, round, lockSecret)]];

for (const [name, open] of stores) {
  test(`#4033 ${name}: rows a core migration reads and no version row - handed with the version row of this lock client`, () => {
    const st = storage(); const s = open(st);
    s.put(...OP_LOG); s.put(...NOTE);
    const got = new Map(JSON.parse(open(st).entries()));
    assert.equal(got.get(CORE_DB_VERSION_KEY), CORE_DB_VERSION, 'the version row is handed, so no core migration runs over rows of this version');
    assert.equal(got.get(OP_LOG[0]), OP_LOG[1]); assert.equal(got.get(NOTE[0]), NOTE[1]);
    assert.equal(got.size, 3);
    assert.equal([...st.m.keys()].filter((k) => /^arena\.(walletdb|lockdb)\./.test(k)).length, 2, 'nothing is written to storage for it');
  });
  test(`#4033 ${name}: a whole database keeps its own version row, an empty one stays empty, one of no migrated row is handed as kept`, () => {
    const st = storage(); const s = open(st);
    assert.deepEqual(JSON.parse(s.entries()), [], 'an empty database is a fresh join (or a recovery), as before');
    s.put(...NOTE);
    assert.deepEqual(JSON.parse(open(st).entries()), [NOTE], 'notes alone: nothing a core migration reads');
    s.put(CORE_DB_VERSION_KEY, '03'); s.put(...OP_LOG);
    const got = new Map(JSON.parse(open(st).entries()));
    assert.equal(got.get(CORE_DB_VERSION_KEY), '03', 'a version row kept is never replaced');
    assert.equal(got.size, 3);
  });
}

test('#4033 lock wallet in memory (past its room): the same version row', () => {
  const st = storage(); const s = lockStoreFor(st, round, lockSecret);
  st.setItem('filler', 'x'.repeat(1600000));                     // past LOCK_ROOM_CHARS: the next put moves the database to memory
  s.put(...OP_LOG);
  const got = new Map(JSON.parse(s.entries()));
  assert.equal(got.get(CORE_DB_VERSION_KEY), CORE_DB_VERSION);
  assert.equal(got.get(OP_LOG[0]), OP_LOG[1]);
});
