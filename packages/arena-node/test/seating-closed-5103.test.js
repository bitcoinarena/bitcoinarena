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
