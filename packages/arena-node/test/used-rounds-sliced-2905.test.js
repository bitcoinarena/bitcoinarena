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
  const { idKey, readUsedRounds, readUsedRoundsSliced, pruneUnusedRounds } = await import('../src/transcript-prune.js');
  const db = openStore(':memory:');
  const N = 20000;
  db.exec('CREATE TABLE plain_marks (round_id BLOB, n INTEGER)');
  const plainIns = db.prepare('INSERT INTO plain_marks VALUES (?, ?)');
  const ins = db.prepare('INSERT INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)');
  db.exec('BEGIN');
  for (let n = 0; n < 300; n++) plainIns.run(id(700000 + n), n);
  for (let n = 1; n <= N; n++) ins.run(id(n), '{"results":[],"reveals":[]}');
  db.exec('COMMIT');
  db.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 1), Buffer.from([1]));
  db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900001), id(N + 1), Buffer.from([1]));
  const once = readUsedRounds(db);
  const page = 500, sliceMs = 5;
  let now = 0, yields = 0, yieldsWithRows = 0, queries = 0, sinceYield = 0, longest = 0;
  let sliceRows = 0, maxCallRows = 0, totalRows = 0;
  const finishSlice = () => {
    longest = Math.max(longest, queries - sinceYield);
    sinceYield = queries;
    sliceRows = 0;
  };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/^SELECT (?:DISTINCT )?round_id\b/.test(sql)) return st;
    return {
      all: (...a) => {
        const rows = st.all(...a);
        queries += 1;
        now += 1;
        maxCallRows = Math.max(maxCallRows, rows.length);
        sliceRows += rows.length;
        totalRows += rows.length;
        return rows;
      },
      iterate: (...a) => {
        queries += 1;
        now += 1;
        let n = 0;
        return (function* () {
          for (const row of st.iterate(...a)) {
            n += 1;
            maxCallRows = Math.max(maxCallRows, n);
            sliceRows += 1;
            totalRows += 1;
            yield row;
          }
        })();
      },
    };
  };
  const sliced = await readUsedRoundsSliced(db, {
    page, sliceMs, clock: () => now,
    yieldNow: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      yields += 1;
      if (sliceRows > 0) yieldsWithRows += 1;
      finishSlice();
    },
  });
  finishSlice();
  db.prepare = prepare;
  assert.equal(sliced.ids.size, once.ids.size, 'the same number of used ids');
  for (const k of once.ids) assert.ok(sliced.ids.has(k), 'every id of the one read is in the sliced read');
  assert.equal(sliced.tables, once.tables);
  assert.ok(totalRows >= once.ids.size, `the stub saw the read rows (${totalRows} of ${once.ids.size})`);
  assert.ok(maxCallRows <= page, `no call reads more than its page bound (${maxCallRows})`);
  assert.ok(yieldsWithRows >= Math.floor(N / page / sliceMs), `the loop is given back between row-bearing slices (${yieldsWithRows} of ${yields} yields)`);
  assert.ok(longest <= sliceMs, `no slice runs more than its bound of queries (${longest})`);
  // A fresh store ensures readUsedRounds above did not pre-create the temp triggers on this connection.
  const markDb = openStore(':memory:');
  markDb.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 5), Buffer.from([5]));
  markDb.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 6), Buffer.from([6]));
  markDb.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 7), Buffer.from([7]));
  markDb.prepare('INSERT INTO rounds (round_id, contract, opened_ms) VALUES (?, ?, 0)').run(id(N + 8), Buffer.from([8]));
  markDb.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900003), id(N + 8), Buffer.from([8]));
  let marked = false, entriesScanned = false;
  const markPrepare = markDb.prepare.bind(markDb);
  markDb.prepare = (sql) => {
    const st = markPrepare(sql);
    if (!/^SELECT (?:DISTINCT )?round_id FROM entries\b/.test(sql) || /\bIS NULL\b/.test(sql)) return st;
    return {
      all: (...a) => { const rows = st.all(...a); if (rows.length < page) entriesScanned = true; return rows; },
      iterate: (...a) => (function* () { yield* st.iterate(...a); entriesScanned = true; })(),
    };
  };
  const used = await readUsedRoundsSliced(markDb, { page, sliceMs: 0, clock: () => 0, yieldNow: async () => {
    await new Promise((resolve) => setImmediate(resolve));
    if (entriesScanned && !marked) {
      marked = true;
      markDb.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 0)').run(id(900002), id(N + 5), Buffer.from([5]));
      markDb.prepare('UPDATE entries SET round_id = ? WHERE entry_id = ?').run(id(N + 7), id(900003));
    }
  } });
  markDb.prepare = markPrepare;
  assert.ok(marked, 'the mark was made during a yield after entries was read');
  assert.ok(!used.ids.has(idKey(id(N + 5))), 'the insert mark came after its table was read: only the trigger holds it');
  assert.ok(!used.ids.has(idKey(id(N + 7))), 'the update mark came after its table was read: only the trigger holds it');
  const r = pruneUnusedRounds({ db: markDb, nowMs: 2000, afterRowid: 0, goesAt: () => 1000, used });
  const left = markDb.prepare('SELECT round_id FROM rounds').all().map((x) => Buffer.from(x.round_id).readUInt32BE(0));
  assert.ok(left.includes(N + 5), 'the round marked by insert during the read stays');
  assert.ok(left.includes(N + 7), 'the round marked by update during the read stays');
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

test('called with its defaults, as the seat calls it: one page a call, and the event loop turns between slices', async (t) => {
  const { readUsedRoundsSliced, USED_PAGE, USED_SLICE_MS } = await import('../src/transcript-prune.js');
  const db = openStore(':memory:');
  const ins = db.prepare('INSERT INTO head_to_head_decisions (round_id, decision) VALUES (?, ?)');
  db.exec('BEGIN');
  for (let n = 1; n <= 3 * USED_PAGE; n++) ins.run(id(n), '{"results":[],"reveals":[]}');
  db.exec('COMMIT');
  // Every query takes a whole slice, so no two may run in one turn of the loop.
  let now = 0, turn = 0, reading = true;
  t.mock.method(performance, 'now', () => now);
  const tick = () => { turn += 1; if (reading) setImmediate(tick); };
  setImmediate(tick);
  const calls = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/^SELECT round_id\b.* FROM head_to_head_decisions\b/.test(sql)) return st;
    return { all: (...a) => { const rows = st.all(...a); now += USED_SLICE_MS; calls.push({ turn, rows: rows.length }); return rows; } };
  };
  let used;
  try {
    used = await readUsedRoundsSliced(db);
  } finally {
    reading = false;
    db.prepare = prepare;
  }
  assert.equal(used.ids.size, 3 * USED_PAGE);
  assert.ok(calls.reduce((n, c) => n + c.rows, 0) >= 3 * USED_PAGE, 'all fixture rows observed');
  assert.ok(calls.every((c) => c.rows <= USED_PAGE), `no call reads more than a page (${calls.map((c) => c.rows)})`);
  assert.equal(new Set(calls.map((c) => c.turn)).size, calls.length, `each slice has its own turn of the loop (${calls.map((c) => c.turn)})`);
});
