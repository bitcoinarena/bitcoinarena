// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2905 (live 2026-12-02: the paid RPS canary VOID every run, "no certified lock set"): profiled on testnet4 seat 7, one
// readUsedRounds held the seat's loop 13.9 s - head_to_head_decisions holds a row for every grid round closed before #3915 (863,304 of
// the 890,906 used ids on a copy of the store) - and the seats' 2-14 s holds at a round's close cost the 3 s lock-set window. The used
// ids are now read in slices with the loop given back between them: the same ids, no slice past its bound, marks made meanwhile kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';

const id = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 0); return b; };

test('the used ids are read in slices: the same ids as one read, the loop given back, no slice longer than its bound', async () => {
  const { readUsedRounds, readUsedRoundsSliced, pruneUnusedRounds } = await import('../src/transcript-prune.js');
  const db = openStore(':memory:');
  const N = 20000;
  const ins = db.prepare('INSERT INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)');
  db.exec('BEGIN');
  for (let n = 1; n <= N; n++) ins.run(id(n), '{"results":[],"reveals":[]}');
  db.exec('COMMIT');
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 1), Buffer.from([1]));
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900001), id(N + 1), Buffer.from([1]));
  const once = readUsedRounds(db);
  // a clock that moves 1 ms per read query: a slice of 20 ms is at most ~20 queries of the 2,000-row pages
  let now = 0, yields = 0, queries = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); if (!/^SELECT DISTINCT round_id/.test(sql)) return st; return { all: (...a) => { queries += 1; now += 1; return st.all(...a); } }; };
  let sinceYield = 0, longest = 0;
  const p = (await import('../src/transcript-prune.js')).readUsedRoundsSliced(db, {
    page: 500, sliceMs: 5, clock: () => now,
    yieldNow: async () => { yields += 1; longest = Math.max(longest, queries - sinceYield); sinceYield = queries; },
  });
  const sliced = await p;
  db.prepare = prepare;
  assert.equal(sliced.ids.size, once.ids.size, 'the same number of used ids');
  for (const k of once.ids) assert.ok(sliced.ids.has(k), 'every id of the one read is in the sliced read');
  assert.equal(sliced.tables, once.tables);
  assert.ok(yields >= Math.floor(N / 500 / 5), `the loop is given back between slices (${yields} times)`);
  assert.ok(longest <= 6, `no slice runs more than its bound of queries (${longest})`);
  // A MARK MADE WHILE THE SLICES RUN IS KEPT: a round marked between two slices stays at the next pass
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 5), Buffer.from([5]));
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 6), Buffer.from([6]));
  let marked = false;
  const used = await readUsedRoundsSliced(db, { page: 500, sliceMs: 0, clock: () => 0, yieldNow: async () => {
    if (!marked) { marked = true; db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900002), id(N + 5), Buffer.from([5])); }
  } });
  const r = pruneUnusedRounds({ db, nowMs: 2000, afterRowid: 0, goesAt: () => 1000, used });
  const left = db.prepare('SELECT round_id FROM rounds').all().map((x) => Buffer.from(x.round_id).readUInt32BE(0));
  assert.ok(left.includes(N + 5), 'the round marked during the read stays');
  assert.ok(!left.includes(N + 6), 'the unmarked one goes');
  assert.equal(r.deleted, 1);
});

test('the seat\'s unused-round pass reads the used ids in slices, never in one hold (server.js)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const pass = src.slice(src.indexOf('const unusedPass = () => {'), src.indexOf('const unusedClock = setInterval(unusedPass'));
  assert.ok(pass.length > 0, 'the pass is found');
  assert.ok(/readUsedRoundsSliced\(db\)/.test(pass), 'the pass starts the sliced read');
  assert.ok(!/readUsedRounds\(db\)/.test(pass), 'and never the one-hold read');
});
