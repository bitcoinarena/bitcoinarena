// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE §23.5 FEE'S HOLD STORE IS GONE FROM THE NODE (RULED 2026-09-25: "the same dead hold-invoice record as the
// hold-store cut. It does not stay so an old round can decode. Delete it.").
// A store from before keeps its table and its row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore } from '../src/store.js';

const tablesOf = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);

test('a store from before keeps its fee_holds table and its row, unread and unrewritten', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fee-holds-old-'));
  try {
    const path = join(dir, 'old.sqlite');
    const raw = new DatabaseSync(path);
    raw.exec('CREATE TABLE fee_holds (entry_id BLOB PRIMARY KEY, round_id BLOB NOT NULL, payment_hash BLOB NOT NULL, '
      + 'amount_msat INTEGER NOT NULL, state TEXT NOT NULL, why TEXT NOT NULL, updated_ms INTEGER NOT NULL, request TEXT)');
    raw.prepare('INSERT INTO fee_holds VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(Buffer.alloc(32, 1), Buffer.alloc(32, 2), Buffer.alloc(32, 3), 2000, 'HELD', 'from before', 1, null);
    raw.close();
    const db = openStore(path);
    const rows = tablesOf(db).includes('fee_holds') ? db.prepare('SELECT COUNT(*) AS n FROM fee_holds').get().n : null;
    db.close();
    assert.equal(rows, 1, 'a store from before lost its fee_holds table or its row');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
