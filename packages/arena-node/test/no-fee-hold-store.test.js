// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE §23.5 FEE'S HOLD STORE IS GONE FROM THE NODE (RULED 2026-09-25: "the same dead hold-invoice record as the
// hold-store cut. It does not stay so an old round can decode. Delete it.").
//
// MEASURED before this test (2026-09-25): round.js defined putFeeHold, feeHold and feeHoldsOf over a `fee_holds` table
// every new store created, and nothing in src/, test/ or tools/ called any of the three. There was no drop helper.
// funding.js's node.holds(roundId) is NOT this store - it is server.js's fundingView, which reads the rounds table - and
// stays.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore } from '../src/store.js';

const HERE = new URL('../', import.meta.url).pathname;
const PACKAGES = new URL('../../', import.meta.url).pathname;
const SELF = new URL(import.meta.url).pathname;
const tablesOf = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);

test('3. a store from before keeps its fee_holds table and its row, unread and unrewritten', () => {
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

// OUTSIDE CALLERS ONLY (RULED 2026-09-25, option a): src/round.js is where the methods are defined, and feeHoldsOf's own
// this.feeHold() sits inside the code assertion 1 covers - so this scan does not read it.
const DEFINING = join(PACKAGES, 'arena-node', 'src', 'round.js');
