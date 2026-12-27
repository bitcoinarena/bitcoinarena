// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE PAGED WALK FOR THE CLOSED ROUNDS (kanban #5103): eachClosedRound (opened order) and eachClosedRoundSince (closed order, from a mark)
// share one private generator. Both hand back exactly what the two former copies did - checked against those copies, kept here as the
// reference - across page sizes, ties on the order column, open rounds, contracts that do not decode, and marks before, inside and past the rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openStore, OPEN, CLOSED } from '../src/store.js';
import { Round } from '../src/round.js';
import { contractFor, b32 } from './window-fixture.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const id = (n) => { const b = new Uint8Array(32); b[0] = 0x51; b[29] = (n >>> 16) & 255; b[30] = (n >>> 8) & 255; b[31] = n & 255; return b; };
const parses = (c) => { try { decodeRoundContract(new Uint8Array(c)); return true; } catch { return false; } };

// the two bodies as they were before #5103, word for word but for `this.db` -> `db`
function* oldOpened(db, page) {
  let at = null;
  for (;;) {
    const rows = at === null
      ? db.prepare('SELECT round_id, contract, opened_ms FROM rounds WHERE state = ? ORDER BY opened_ms, round_id LIMIT ?').all(CLOSED, page)
      : db.prepare('SELECT round_id, contract, opened_ms FROM rounds WHERE state = ? AND (opened_ms > ? OR (opened_ms = ? AND round_id > ?)) '
        + 'ORDER BY opened_ms, round_id LIMIT ?').all(CLOSED, at.openedMs, at.openedMs, at.roundId, page);
    if (!rows.length) return;
    const last = rows[rows.length - 1];
    at = { openedMs: last.opened_ms, roundId: last.round_id };
    const full = rows.length === page;
    yield* rows.filter((r) => parses(r.contract)).map((r) => new Uint8Array(r.round_id));
    if (!full) return;
  }
}
function* oldClosed(db, closedMs, page) {
  let at = null;
  for (;;) {
    const rows = at === null
      ? db.prepare('SELECT round_id, contract, closed_ms FROM rounds WHERE state = ? AND closed_ms >= ? ORDER BY closed_ms, round_id LIMIT ?').all(CLOSED, closedMs, page)
      : db.prepare('SELECT round_id, contract, closed_ms FROM rounds WHERE state = ? AND (closed_ms > ? OR (closed_ms = ? AND round_id > ?)) '
        + 'ORDER BY closed_ms, round_id LIMIT ?').all(CLOSED, at.closedMs, at.closedMs, at.roundId, page);
    if (!rows.length) return;
    const last = rows[rows.length - 1];
    at = { closedMs: last.closed_ms, roundId: last.round_id };
    const full = rows.length === page;
    yield* rows.filter((r) => parses(r.contract)).map((r) => new Uint8Array(r.round_id));
    if (!full) return;
  }
}

function store() {
  const db = openStore(':memory:');
  const contract = encodeRoundContract(contractFor([b32(0x11), b32(0x33)], 3000n, ['wss://r.example']));
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)');
  for (let n = 0; n < 700; n++) {
    // opened order and closed order differ; both columns repeat (ties broken by the id); some open rounds, some bad contracts
    const openedMs = 1000 + Math.floor(n / 3), closedMs = 5000 + Math.floor(((n * 37) % 700) / 4);
    put.run(id(n), n % 17 === 0 ? Uint8Array.of(0, 1, 2) : contract, n % 11 === 0 ? OPEN : CLOSED, openedMs, closedMs);
  }
  return db;
}

test('#5103 eachClosedRound: same rounds, same order as the former copy, at every page size', () => {
  const db = store(), round = new Round(db);
  for (const page of [1, 2, 3, 7, 100, 512, 1000]) {
    const want = [...oldOpened(db, page)].map(toHex);
    assert.ok(want.length > 500);
    assert.deepEqual([...round.eachClosedRound({ page })].map(toHex), want, `page ${page}`);
  }
  assert.deepEqual(round.closedRounds().map(toHex), [...oldOpened(db, 512)].map(toHex));
  db.close();
});

test('#5103 eachClosedRoundSince: same rounds, same order as the former copy, for every mark and page size', () => {
  const db = store(), round = new Round(db);
  for (const page of [1, 3, 7, 100, 512]) {
    for (const from of [0, 5000, 5001, 5087, 5174, 5175, 99999]) {
      const want = [...oldClosed(db, from, page)].map(toHex);
      assert.deepEqual([...round.eachClosedRoundSince(from, { page })].map(toHex), want, `page ${page} from ${from}`);
    }
  }
  assert.equal([...round.eachClosedRoundSince(99999)].length, 0);
  // closedToResume still ends with the rounds closed since the mark
  assert.deepEqual([...round.closedToResume({ closedBefore: 5100 })].map(toHex), [...oldClosed(db, 5100, 512)].map(toHex));
  db.close();
});

test('#5103 both stay lazy: one page read before the first id', () => {
  const db = store();
  let most = 0, runs = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM rounds WHERE state/.test(sql)) return st;
    return { all: (...a) => { runs++; const rows = st.all(...a); most = Math.max(most, rows.length); return rows; }, get: (...a) => st.get(...a) };
  };
  const round = new Round(db);
  for (const it of [round.eachClosedRound({ page: 50 }), round.eachClosedRoundSince(5000, { page: 50 })]) {
    most = 0; runs = 0;
    it.next();
    assert.equal(runs, 1);
    assert.equal(most, 50);
  }
  db.close();
});

// ---- kanban #5530: each later page seeks its cursor in the index; the rounds handed back are the former copies' ----

const WALKS = [
  { column: 'opened_ms', index: 'rounds_by_state_opened', walk: (round, db, page) => round.eachClosedRound({ page }), old: (db, page) => oldOpened(db, page) },
  { column: 'closed_ms', index: 'rounds_by_state_closed', walk: (round, db, page) => round.eachClosedRoundSince(0, { page }), old: (db, page) => oldClosed(db, 0, page) },
];
// rows [n, state, openedMs, closedMs]; ties in both columns, ids not in insert order
function storeOf(rows) {
  const db = openStore(':memory:');
  const contract = encodeRoundContract(contractFor([b32(0x11), b32(0x33)], 3000n, ['wss://r.example']));
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)');
  for (const [n, state, openedMs, closedMs] of rows) put.run(id(n), contract, state, openedMs, closedMs);
  return db;
}
const tied = (count) => Array.from({ length: count }, (_, i) => [1 + ((i * 7919) % 1009), CLOSED, 100 + Math.floor(i / 5), 200 + Math.floor(i / 5)]);

test('#5530 closed walk: empty, one row, one full page, ties over a page edge - and a closed round with no close time', () => {
  for (const rows of [[], tied(1), tied(4), tied(8), tied(23), [...tied(9), [2000, CLOSED, 101, null], [2001, OPEN, 101, null]]]) {
    for (const { column, walk, old } of WALKS) {
      const db = storeOf(rows), round = new Round(db);
      for (const page of [1, 4, 8]) {
        const got = [...walk(round, db, page)].map(toHex);
        assert.deepEqual(got, [...old(db, page)].map(toHex), `${column}, ${rows.length} rows, page ${page}`);
        assert.equal(new Set(got).size, got.length);
      }
      db.close();
    }
  }
});

test('#5530 closed walk: a round opened, closed or deleted between two pages is taken or left as before', () => {
  const page = 4;
  const change = (db, column) => {
    const close = db.prepare('UPDATE rounds SET state = ?, closed_ms = ? WHERE round_id = ?');
    const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) SELECT ?, contract, ?, ?, ? FROM rounds LIMIT 1');
    const cursorMs = db.prepare(`SELECT ${column} AS ms FROM rounds WHERE state = ? ORDER BY ${column}, round_id LIMIT 1 OFFSET ?`).get(CLOSED, page - 1).ms;
    // at the cursor's own time on both sides of its id, before it and after it; one opened and still open; one opened long ago closed now
    put.run(id(0), CLOSED, cursorMs, cursorMs);
    put.run(id(3000), CLOSED, cursorMs, cursorMs);
    put.run(id(3001), CLOSED, 1, 1);
    put.run(id(3002), CLOSED, 900, 900);
    put.run(id(3003), OPEN, 900, null);
    close.run(CLOSED, 901, id(1500));
    // the last round, not yet read, and one already read
    db.prepare(`DELETE FROM rounds WHERE round_id IN (SELECT round_id FROM rounds WHERE state = ? AND ${column} < 900 ORDER BY ${column} DESC LIMIT 1)`).run(CLOSED);
    db.prepare(`DELETE FROM rounds WHERE round_id IN (SELECT round_id FROM rounds WHERE state = ? ORDER BY ${column}, round_id LIMIT 1 OFFSET 1)`).run(CLOSED);
  };
  const rows = [...tied(23), [1500, OPEN, 102, null]];
  for (const { column, walk, old } of WALKS) {
    for (const at of [1, page, page + 1]) {
      const run = (from) => {
        const db = storeOf(rows), it = from(db), got = [];
        for (let i = 0; i < at; i++) got.push(toHex(it.next().value));
        change(db, column);
        got.push(...[...it].map(toHex));
        db.close();
        return got;
      };
      const want = run((db) => old(db, page));
      assert.ok(want.includes(toHex(id(3002))) && !want.includes(toHex(id(3001))), 'the change reached the walk');
      assert.deepEqual(run((db) => walk(new Round(db), db, page)), want, `${column}, changed after ${at}`);
    }
  }
});

test('#5530 closed walk: every later page seeks past its cursor in the index, with and without ANALYZE; without the index it still answers', () => {
  for (const { column, index, walk, old } of WALKS) {
    const db = storeOf(tied(200));
    const want = [...old(db, 16)].map(toHex);
    const prepare = db.prepare.bind(db);
    for (const stage of ['as opened', 'analyzed']) {
      if (stage === 'analyzed') db.exec('ANALYZE');
      const later = [];
      db.prepare = (sql) => {
        if (/FROM rounds WHERE state/.test(sql) && /round_id > \?/.test(sql)) later.push(sql);
        return prepare(sql);
      };
      assert.deepEqual([...walk(new Round(db), db, 16)].map(toHex), want, stage);
      db.prepare = prepare;
      assert.ok(later.length >= 10, `${later.length} later pages`);
      // openStore keeps each compiled statement: the stage in the text, so no plan is one compiled before it
      const plan = prepare(`EXPLAIN QUERY PLAN ${later[0]} -- ${stage}`).all(1, 1, 1, new Uint8Array(32), 16).map((r) => r.detail).join(' / ');
      assert.match(plan, new RegExp(`^SEARCH rounds USING INDEX ${index} \\(state=\\? AND ${column}>\\?\\)`), stage);
    }
    db.exec(`DROP INDEX ${index}`);
    assert.deepEqual([...walk(new Round(db), db, 16)].map(toHex), want, 'no index');
    db.close();
  }
});
