// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3904 (2.0): no round index reads the whole rounds table in one statement - the heartbeat agent, the stall book and the
// presence book did, as the 1.9 seating agent did (869,467 contracts at once on a copy of a testnet4 seat).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { roundsAfter, ROUNDS_PAGE } from '../src/rounds-paged.js';

test('roundsAfter answers every row after the rowid in order, never more than a page per statement', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const put = db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)');
  const n = 2 * ROUNDS_PAGE + 5;
  for (let i = 0; i < n; i++) put.run(new Uint8Array([i & 255, i >> 8]), new Uint8Array(8));
  let most = 0; const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); const all = st.all.bind(st); st.all = (...a) => { const r = all(...a); most = Math.max(most, r.length); return r; }; return st; };
  const ids = [...roundsAfter(db, 'rowid AS n, round_id', 3)].map((r) => r.n);
  assert.equal(ids.length, n - 3);
  assert.deepEqual(ids.slice(0, 3), [4, 5, 6]);
  assert.ok(ids.every((x, i) => i === 0 || x === ids[i - 1] + 1), 'out of order');
  assert.ok(most <= ROUNDS_PAGE, `one statement held ${most} rounds`);
});

test('no src module reads every round contract after a rowid in one .all() (kanban #3904)', () => {
  const dir = new URL('../src/', import.meta.url);
  const bad = readdirSync(dir).filter((f) => f.endsWith('.js'))
    .filter((f) => /contract FROM rounds WHERE rowid > \? ORDER BY rowid'\)\.all\(/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(bad, []);
});

// kanban #5527: the seating index and the heartbeat index read a round's start and entry close off its stored bytes (TIMES_COLUMN) and decode
// only the rounds that can still matter - each start decoded all ~960,000 stored contracts twice before (~58 GB allocated in 10 min)
import { TIMES_COLUMN, timesOf, contractAtRow } from '../src/rounds-paged.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { contractFor } from './window-fixture.js';

test('TIMES_COLUMN reads the start and entry close a decode gives, for any value (kanban #5527)', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const nodes = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
  for (const [start, close] of [[60500n, 60000n], [1797610991123n, 1797610000000n], [2n ** 63n + 5n, 2n ** 40n]]) {
    const bytes = encodeRoundContract({ ...contractFor(nodes), startTimeMs: start, entryCloseMs: close });
    const c = decodeRoundContract(bytes);
    db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)').run(new Uint8Array(32), bytes);
    const row = db.prepare(`SELECT rowid AS n, ${TIMES_COLUMN} FROM rounds ORDER BY rowid DESC LIMIT 1`).get();
    assert.deepEqual(timesOf(row.times_5527), { startTimeMs: c.startTimeMs, entryCloseMs: c.entryCloseMs });
    assert.deepEqual(contractAtRow(db, row.n), new Uint8Array(bytes));
  }
  assert.equal(timesOf(new Uint8Array(3)), null, 'a short contract is decoded as before');
});

test('the seating and heartbeat indexes skip long-past rounds before decoding them (kanban #5527)', () => {
  for (const f of ['seating-agent.js', 'heartbeat-agent.js']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.match(src, /TIMES_COLUMN/, `${f} reads whole contracts again`);
    assert.doesNotMatch(src, /decodeRoundContract\(new Uint8Array\(r\.contract\)\)/, `${f} decodes every row's contract`);
  }
});
