// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// STATE MACHINE AUDIT #5152 (protocol 42 candidate): A SEAT DB FROM THE VERSION-40 POCKET BUILD OPENS UNDER 42.
//
// The pocket_tickets table first shipped (kanban #4895 part 1, rule of version 40) as
//   (hoster, round_id, player, id, amount_msat, expiry_ms, signed_ms, PRIMARY KEY (hoster, round_id, player)).
// Protocol 42 changes it to carry claim_key and key it by (hoster, id), but writes it with CREATE TABLE IF NOT EXISTS
// only - an existing table is left as it was - and then creates an index on claim_key. A seat whose db already holds the
// old table (every seat that ran the 2.0 line since 12-14) must still open its store and keep signing tickets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStore } from '../src/store.js';

const OLD_POCKET_TABLE = `
  CREATE TABLE IF NOT EXISTS pocket_tickets (
    hoster      BLOB NOT NULL,
    round_id    BLOB NOT NULL,
    player      BLOB NOT NULL,
    id          BLOB NOT NULL,
    amount_msat TEXT NOT NULL,
    expiry_ms   INTEGER NOT NULL,
    signed_ms   INTEGER NOT NULL,
    PRIMARY KEY (hoster, round_id, player)
  );
  CREATE INDEX IF NOT EXISTS pocket_tickets_by_hoster ON pocket_tickets (hoster, expiry_ms);`;

test('#5152 a store holding the version-40 pocket_tickets table opens, and the table then carries claim_key', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm5152-pocket-'));
  const path = join(dir, 'seat.db');
  const old = new DatabaseSync(path);
  old.exec(OLD_POCKET_TABLE);
  old.prepare('INSERT INTO pocket_tickets (hoster, round_id, player, id, amount_msat, expiry_ms, signed_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), new Uint8Array(32).fill(4), '1000', Date.now() + 60000, Date.now());
  old.close();

  let db = null, err = null;
  try { db = openStore(path); } catch (e) { err = e; }
  assert.equal(err && err.message, null, `openStore of a seat db with the version-40 pocket table must not throw (got: ${err && err.message})`);
  const cols = db.prepare('PRAGMA table_info(pocket_tickets)').all().map((c) => c.name);
  assert.ok(cols.includes('claim_key'), `pocket_tickets must carry claim_key after the open (has: ${cols.join(', ')})`);
});

test('#5152 F1 the old rows are kept aside, the new table signs tickets, and a second open changes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm5152-pocket-'));
  const path = join(dir, 'seat.db');
  const old = new DatabaseSync(path);
  old.exec(OLD_POCKET_TABLE);
  old.prepare('INSERT INTO pocket_tickets (hoster, round_id, player, id, amount_msat, expiry_ms, signed_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), new Uint8Array(32).fill(3), new Uint8Array(32).fill(4), '1000', Date.now() + 60000, Date.now());
  old.close();
  const db = openStore(path);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets_v40').get().n, 1, 'the v40 row is kept aside');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pocket_tickets').get().n, 0, 'the v40 row is not counted by 42');
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'pocket_tickets'").all().map((r) => r.name);
  assert.ok(idx.includes('pocket_tickets_open') && idx.includes('pocket_tickets_by_claim'), `the new table has its indexes (has: ${idx.join(', ')})`);
  db.close();
  const again = openStore(path);
  const tables = again.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'pocket_tickets%'").all().map((r) => r.name).sort();
  assert.deepEqual(tables, ['pocket_tickets', 'pocket_tickets_heard', 'pocket_tickets_v40'], 'the heard table (spec ruling #5239 B) beside them');
});
