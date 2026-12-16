// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4835 - LONG-RUNNING STATE (wf1489 a20 e0-longrun-nostr-1): the Nostr results book (and the badge book, same walk) asks on EVERY tick
// for the ACCEPTED rounds since (start - lookback) that it has not published yet. The window never moves forward with uptime and
// lock_settlements has no index on made_ms, so each tick reads and groups every ACCEPTED settlement the seat ever made in the
// window (lower(hex()) per row, NOT IN per row, GROUP BY over all) - even when nothing at all is new. On a seat that has run
// for weeks the tick holds the event loop for a time that grows with history.
// Safe behaviour: a tick with nothing new costs about the same whatever the history holds (well under a frame budget).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { acceptedNotInWalk } from '../src/nostr-results.js';

const mkDb = () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE lock_settlements (round_id BLOB PRIMARY KEY, txid TEXT NOT NULL, message BLOB NOT NULL, signature BLOB NOT NULL,
      state TEXT NOT NULL, why TEXT NOT NULL, made_ms INTEGER NOT NULL);
    CREATE TABLE fed_lock_settlements (round_id BLOB NOT NULL, federation_id TEXT NOT NULL, txid TEXT NOT NULL, message BLOB NOT NULL,
      signature BLOB NOT NULL, state TEXT NOT NULL, why TEXT NOT NULL, made_ms INTEGER NOT NULL, PRIMARY KEY (round_id, federation_id));
    CREATE TABLE nostr_results (round_id TEXT PRIMARY KEY, event TEXT NOT NULL, made_ms INTEGER NOT NULL);
    CREATE INDEX lock_settlements_state_made ON lock_settlements (state, made_ms);
    CREATE INDEX fed_lock_settlements_state_made ON fed_lock_settlements (state, made_ms);`);   // as store.js holds them (kanban #4835)
  return db;
};
const fill = (db, n, t0) => {
  const ls = db.prepare('INSERT INTO lock_settlements VALUES (?, ?, ?, ?, ?, ?, ?)');
  const fs = db.prepare('INSERT INTO fed_lock_settlements VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const nr = db.prepare('INSERT INTO nostr_results VALUES (?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < n; i++) {
    const rid = Buffer.alloc(32); rid.writeUInt32BE(i, 28); rid.writeUInt32BE(0xabcdef01, 0);
    const at = t0 + i * 6000;
    ls.run(rid, 't', Buffer.alloc(1), Buffer.alloc(1), 'ACCEPTED', '', at);
    fs.run(rid, 'f'.repeat(64), 't', Buffer.alloc(1), Buffer.alloc(1), 'ACCEPTED', '', at);
    nr.run(rid.toString('hex'), '{}', at);   // already published: nothing new
  }
  db.exec('COMMIT');
};
const tickCost = (db, since) => {
  const walk = acceptedNotInWalk(db, 'nostr_results');
  walk(since);   // warm
  const t = process.hrtime.bigint();
  for (let k = 0; k < 3; k++) assert.deepEqual(walk(since), []);
  return Number(process.hrtime.bigint() - t) / 3e6;
};

test('a tick with nothing new does not cost time that grows with the seat\'s settled history', () => {
  const t0 = 1_760_000_000_000;
  const small = mkDb(); fill(small, 2000, t0);
  const big = mkDb(); fill(big, 200_000, t0);   // ~2 weeks of one round every 6 s: what a long-running seat holds
  const cSmall = tickCost(small, t0 - 1);
  const cBig = tickCost(big, t0 - 1);
  console.log(`tick with nothing new: ${cSmall.toFixed(1)} ms at 2,000 settled rounds, ${cBig.toFixed(1)} ms at 200,000`);
  assert.ok(cBig < 50, `a tick with nothing new held the event loop ${cBig.toFixed(1)} ms at 200,000 settled rounds (${cSmall.toFixed(1)} ms at 2,000)`);
});

const ridOf = (i) => { const r = Buffer.alloc(32); r.writeUInt32BE(i, 28); r.writeUInt32BE(0x12345678, 0); return r; };
const settle = (db, i, at, state = 'ACCEPTED') =>
  db.prepare('INSERT OR REPLACE INTO lock_settlements VALUES (?, ?, ?, ?, ?, ?, ?)').run(ridOf(i), 't', Buffer.alloc(1), Buffer.alloc(1), state, '', at);
const book = (db, rid) => db.prepare('INSERT OR IGNORE INTO nostr_results VALUES (?, ?, ?)').run(rid, '{}', 0);
const hex = (i) => ridOf(i).toString('hex');

test('the walk still hands out every new round, and asks again for a round the book skipped', () => {
  const db = mkDb(); const t0 = 1_760_000_000_000;
  for (let i = 0; i < 120; i++) settle(db, i, t0 + i * 1000);
  const walk = acceptedNotInWalk(db, 'nostr_results', 50);
  const seen = [];
  for (let k = 0; k < 3; k++) for (const rid of walk(t0 - 1)) { seen.push(rid); if (rid !== hex(7)) book(db, rid); }   // round 7 skipped
  assert.equal(new Set(seen).size, 120);
  // later rounds, one ACCEPTED only now (written again with made_ms now, as round.js does), and the skipped round asked again
  settle(db, 500, t0 + 900_000); settle(db, 501, t0 + 900_001, 'SUBMITTING');
  const next = []; for (let k = 0; k < 4; k++) for (const rid of walk(t0 - 1)) { next.push(rid); if (rid !== hex(7)) book(db, rid); }
  assert.ok(next.includes(hex(500)), 'a new ACCEPTED round is handed out');
  assert.ok(!next.includes(hex(501)), 'a round not ACCEPTED is not');
  assert.ok(next.includes(hex(7)), 'a skipped round is asked again');
  settle(db, 501, t0 + 1_000_000);
  const last = []; for (let k = 0; k < 4; k++) for (const rid of walk(t0 - 1)) { last.push(rid); book(db, rid); }
  assert.ok(last.includes(hex(501)), 'a round turned ACCEPTED later is handed out');
  assert.ok(last.includes(hex(7)), 'the skipped round is asked again until the book keeps it');
  assert.deepEqual([walk(t0 - 1), walk(t0 - 1), walk(t0 - 1)].flat(), [], 'all kept: nothing more');
});
