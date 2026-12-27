// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE RETURN TICK WALKS THE STORED ROUNDS ONLY WHEN A CLAIM NAMES THIS SEAT (§5A.3, kanban #727): after the first call for a key, a tick reads
// no round while no claim or offer held names it, and a claim that names it is answered at the next tick. Work is counted, not timed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { presenceBook } from '../src/presence-book.js';

const NOW = 1_800_000_000_000;
const ME = 'ab'.repeat(32), OTHER = 'cd'.repeat(32);
// three rounds that close inside the tick's window, each on its own census root
const ROOTS = ['11'.repeat(32), '2e'.repeat(32), 'f3'.repeat(32)];
const claim = (node, certs = {}) => ({ claims: [{ node, proofs: [] }], certs });

/** A store of the three rounds. `tick(book, key)`: the rounds returned (by number) and how many stored rounds the call read. */
function seat() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB, state TEXT, opened_ms INTEGER)');
  for (let i = 1; i <= 3; i++) db.prepare('INSERT INTO rounds VALUES (?, ?, ?, ?)').run(new Uint8Array(32).fill(i), new Uint8Array(1), 'open', NOW);
  let read = 0;
  const counted = { exec: (sql) => db.exec(sql), get isTransaction() { return db.isTransaction; }, prepare: (sql) => {
    const statement = db.prepare(sql);
    if (!/^SELECT round_id FROM rounds/.test(sql)) return statement;
    return { all: (...args) => { const rows = statement.all(...args); read += rows.length; return rows; } };
  } };
  const start = () => presenceBook({ round: { db: counted, get: () => null, now: () => NOW }, roster: {}, verify: () => false,
    closeOfRound: () => BigInt(NOW + 30000), rootOfRound: (rid) => ROOTS[rid[0] - 1] });
  const tick = (book, key = ME) => { read = 0; const out = book.roundsToReturn(key, NOW).map((rid) => rid[0]); return { out, read }; };
  return { db, start, tick };
}
const QUIET = { out: [], read: 0 };

test('no claim or offer names this seat: the first tick reads the rounds, the later ones none', () => {
  const S = seat(), book = S.start();
  assert.deepEqual(S.tick(book), { out: [], read: 3 });
  assert.deepEqual(S.tick(book), QUIET);
  assert.equal(book.keepClaim(ROOTS[0], claim(OTHER)).ok, true);
  assert.deepEqual(S.tick(book), QUIET, 'an offer naming another seat');
  // a certificate lists the keys of the seats drawn, this one's among them: that is no claim against it
  assert.equal(book.standClaim(ROOTS[1], claim(OTHER, { [`${ROOTS[1]}:game`]: `00${ME}00` })), true);
  assert.deepEqual(S.tick(book), QUIET, 'a claim whose certificate holds this seat\'s key');
});

test('an offer or a claim naming this seat that comes between two ticks is answered at the next one', () => {
  const S = seat(), book = S.start();
  S.tick(book);
  assert.equal(book.keepClaim(ROOTS[0], claim(ME.toUpperCase())).ok, true);   // kept in lower case
  assert.deepEqual(S.tick(book), { out: [1], read: 3 });
  assert.deepEqual(S.tick(book, ME.toUpperCase()), { out: [1], read: 3 });
  assert.equal(book.dropOffer(ROOTS[0], claim(ME)), true);
  assert.deepEqual(S.tick(book).out, [], 'the offer dropped');

  const T = seat(), other = T.start();
  T.tick(other);
  assert.equal(other.standClaim(ROOTS[2], claim(ME)), true);
  assert.deepEqual(T.tick(other), { out: [3], read: 3 });
  assert.equal(other.standClaim(ROOTS[2], claim(OTHER)), true);
  assert.deepEqual(T.tick(other).out, [], 'the claim replaced by one that does not name it');
});

test('after a restart the claims and offers already held are found, and another key is searched for anew', () => {
  for (const keep of [(book) => book.keepClaim(ROOTS[1], claim(ME)), (book) => book.standClaim(ROOTS[1], claim(ME))]) {
    const S = seat();
    keep(S.start());
    const book = S.start();
    assert.deepEqual(S.tick(book), { out: [2], read: 3 });
    assert.deepEqual(S.tick(book), { out: [2], read: 3 }, 'and at every tick after');
    assert.deepEqual(S.tick(book, OTHER), { out: [], read: 3 }, 'the first tick of another key reads');
    assert.deepEqual(S.tick(book, OTHER), QUIET);
    assert.deepEqual(S.tick(book), { out: [2], read: 3 });
  }
});

test('a first tick inside a transaction that is rolled back forgets nothing: the claim it took away is found again', () => {
  const S = seat();
  S.start().standClaim(ROOTS[1], claim(ME));
  const book = S.start();
  S.db.exec('BEGIN');
  S.db.exec('DELETE FROM absent_claims');
  assert.deepEqual(S.tick(book).out, []);
  S.db.exec('ROLLBACK');
  assert.deepEqual(S.tick(book).out, [2]);
});
