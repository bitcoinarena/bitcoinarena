// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4561 (wf20 c0-longrun-attest 2, gap in #4290): the drawn attestor keeps each word it signs in the seat's database (drawn_words, kanban #1376)
// and each "rises" market's opening value (drawn_starts) with INSERT OR IGNORE - and nothing ever deletes them: no DELETE in
// drawn-attestor.js or server.js, and transcript-prune's sweep only knows tables with a round_id column (these key by `round`). One row
// per drawn round this seat was drawn for, forever - days, months of uptime and restarts. The in-memory `words` map is cut to 512, but the
// table is not, and #4290 fixed only price_ends of the same kind. Safe behaviour: once a round is long past its due time (KEEP_MS after
// its window's end, far past any late peer pull), its word row goes - the table is bounded by the rounds still due, not by uptime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { DrawnAttestor, KEEP_MS, STORE_KEEP_MS, MEMORY_ROUNDS, drawnStoreOf } from '../src/drawn-attestor.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const secret = (() => { const s = new Uint8Array(32); s[31] = 1; return s; })();
const KEY = toHex(schnorr.getPublicKey(secret));
const verify = (sg, m, k) => { try { return schnorr.verify(sg, m, k); } catch { return false; } };

test('drawn_words rows of rounds long past their due time are let go', async () => {
  const db = new DatabaseSync(':memory:');
  let clock = 0;
  let due = [];
  const a = new DrawnAttestor({
    db, selfKey: KEY, sign: (d) => schnorr.sign(d, secret), verify, attestorsFor: () => [KEY], peersFor: () => [],
    due: () => due, readPrice: () => 8000000 + (clock / 10000) % 5, now: () => clock, hold: async () => false, threshold: 5,
  });
  const N = 300;
  const rounds = Array.from({ length: N }, (_, i) => { const r = new Uint8Array(32); r[0] = i >> 8; r[1] = i & 255; r[2] = 0x77; return r; });
  const window = { startMs: 900000n, endMs: 1800000n };
  for (let t = 780000; t <= 1810000; t += 10000) { clock = t; await a.read(); }
  due = rounds.map((roundId) => ({ roundId, window }));
  await a.pass();
  const signed = db.prepare('SELECT COUNT(*) AS n FROM drawn_words').get().n;
  assert.equal(signed, N, 'every due round got its word kept');
  // three days on (far past KEEP_MS ~ 24.5 h after the window's end): no round of these is due any more
  due = [];
  for (let t = 1810000 + 3 * 86400000; t < 1810000 + 3 * 86400000 + 60000; t += 10000) { clock = t; await a.read(); await a.pass(); }
  const left = db.prepare('SELECT COUNT(*) AS n FROM drawn_words').get().n;
  const samples = db.prepare('SELECT COUNT(*) AS n FROM drawn_samples').get().n;
  console.log(`  ${signed} words signed; 3 days later (KEEP_MS ${KEEP_MS} ms): drawn_words ${left} rows, drawn_samples ${samples} rows (pruned)`);
  assert.ok(left === 0, `drawn_words still holds ${left} rows of rounds whose window ended 3 days ago: one row per drawn round, never deleted (gap in #4290)`);
});

test('kanban #4561: drawn_starts rows go too, a row from before kept_ms is dated and kept, a fresh one stays', () => {
  const db = new DatabaseSync(':memory:');
  // a seat's database from before kanban #4561: no kept_ms column
  db.exec('CREATE TABLE drawn_words (round TEXT PRIMARY KEY, word TEXT NOT NULL); CREATE TABLE drawn_starts (round TEXT PRIMARY KEY, value TEXT NOT NULL)');
  db.prepare('INSERT INTO drawn_words (round, word) VALUES (?, ?)').run('old', '{"x":1}');
  const store = drawnStoreOf(db);
  assert.deepEqual(store.word('old'), { x: 1 }, 'an old row is still served');
  store.keepStart('s1', 5n, 1000);
  store.keepStart('s2', 7n, 1000 + STORE_KEEP_MS);
  store.keepWord('w1', { a: 1 }, 1000);
  store.prune(1000 + STORE_KEEP_MS);
  assert.equal(store.start('s1'), undefined);
  assert.equal(store.start('s2'), 7n);
  assert.equal(store.word('w1'), null);
  assert.deepEqual(store.word('old'), { x: 1 }, 'a row from before kept_ms is dated to now, not dropped at once');
});

test('kanban #4561: held and starts in memory keep at most MEMORY_ROUNDS rounds not due', async () => {
  const a = new DrawnAttestor({ selfKey: KEY, sign: (d) => schnorr.sign(d, secret), verify, attestorsFor: () => [KEY], peersFor: () => [],
    due: () => [], readPrice: () => null, now: () => 0, hold: async () => false });
  for (let i = 0; i < 3000; i++) { a.held.add(`h${i}`); a.starts.set(`s${i}`, BigInt(i)); }
  await a.pass();
  assert.ok(a.held.size <= MEMORY_ROUNDS && a.starts.size <= MEMORY_ROUNDS, `held ${a.held.size}, starts ${a.starts.size}`);
  assert.ok(a.held.has('h2999') && a.starts.has('s2999'), 'the newest are kept');
});
