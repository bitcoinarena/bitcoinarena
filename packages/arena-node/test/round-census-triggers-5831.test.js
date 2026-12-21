// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5831 (owner's decision B, lazy delete): round_census stays in step with updates and reused rowids through SQLite triggers created at
// openStore (CREATE TRIGGER IF NOT EXISTS), with no AFTER DELETE trigger so pruneUnusedRounds stays fast. Pruned rows may stay in round_census
// but are never read as live (roundsOfRoot checks rounds by rowid and round_id; stall-book namesRoot rejects missing rounds). A round inserted
// into a reused pruned rowid (by raw SQL or indexRoundCensus) is indexed; a contract repaired from unparseable bytes or replaced with another
// root/height replaces its round_census row; and a persisted stallBook matches a fresh book in all three cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { stallBook } from '../src/stall-book.js';
import { fillRoundCensusAll, indexRoundCensus, roundsOfRoot } from '../src/round-census.js';
import { pruneUnusedRounds } from '../src/transcript-prune.js';
import { encodeRoundContract, decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { roundContract } from './signed-season-fixture.js';

const BASE = roundContract({ gameId: '11'.repeat(32), startMs: 1, n: 0 }).c;
const T = 1_800_000_000_000;
const H = 200_000;
const STALLED_NODE = Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? 1 : 0x44));
const STALLED_HEX = toHex(STALLED_NODE);
const ENTRIES = [
  { pubkey: STALLED_NODE, bondSats: 1n },
  ...Array.from({ length: 20 }, (_, i) => ({
    pubkey: Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0x02 : j === 31 ? 100 + i : 0x44)),
    bondSats: 1_000_000n,
  })),
];
const rootBytes = (g) => Uint8Array.from({ length: 32 }, (_, j) => (j === 0 ? 0xc0 : j === 1 ? g : 0x33));
const makeContract = (n, rootNum, height = H - 3) => {
  const c = { ...BASE, startTimeMs: 1_700_000_000_000n + BigInt(n) * 1000n, censusRoot: rootBytes(rootNum), censusHeight: height };
  return { c, rid: roundId(c), ridHex: toHex(roundId(c)), bytes: encodeRoundContract(c) };
};

function setup(rootNum) {
  const db = openStore(':memory:');
  const duty = new Set();
  const rootHex = toHex(rootBytes(rootNum));
  const claimsFor = (roots) => roots.map((r) => ({
    root: toHex(rootBytes(r)),
    claim: { claims: [], certs: {}, stalled: [{ node: STALLED_HEX, carried: { root: '00'.repeat(32), roundId: '00'.repeat(32), h3: H - 4 } }] },
  }));
  let claims = claimsFor([rootNum]);
  const round = {
    db, pubkey: new Uint8Array(32).fill(7), now: () => 0, signerNodes: () => [],
    contractOf: (rid) => {
      const r = db.prepare('SELECT contract FROM rounds WHERE round_id = ?').get(rid);
      try { return r ? decodeRoundContract(new Uint8Array(r.contract)) : null; } catch { return null; }
    },
  };
  const presence = { claimsHeld: () => claims, dutyOf: (rid) => ({ ok: duty.has(rid) }), heldCert: () => null, drawOf: () => null };
  const makeBook = () => stallBook({ round, presence, verify: () => true, sign: () => new Uint8Array(64) });
  const carriedOf = async (book) => {
    const got = await book.forPosting({ entries: ENTRIES, t: T, censusHeight: H });
    const e = got.stalled.find((x) => x.node === STALLED_HEX);
    return e ? { root: e.carried.root, roundId: e.carried.roundId, h3: e.carried.h3 } : null;
  };
  return { db, duty, rootHex, setClaims: (roots) => { claims = claimsFor(roots); }, makeBook, carriedOf };
}

test('#5831 pruned row is never read as live and a new round on its reused rowid is indexed and carried', async () => {
  const s = setup(1);
  const put = s.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)');
  const r1 = makeContract(1, 1);
  const a1 = put.run(r1.rid, r1.bytes);
  indexRoundCensus(s.db, a1.lastInsertRowid);
  fillRoundCensusAll(s.db);
  s.duty.add(r1.ridHex);

  const book = s.makeBook();
  assert.deepEqual(await s.carriedOf(book), { root: s.rootHex, roundId: r1.ridHex, h3: H - 4 });

  const pruned = pruneUnusedRounds({ db: s.db, nowMs: 2000, goesAt: () => 1000 });
  assert.equal(pruned.deleted, 1);
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM round_census').get().n, 1, 'pruned row may stay in round_census');
  assert.deepEqual(roundsOfRoot(s.db, s.rootHex), [], 'pruned row must never be returned by roundsOfRoot');
  assert.equal(await s.carriedOf(book), null, 'deleted round must not be carried by persisted stall-book');
  assert.equal(await s.carriedOf(s.makeBook()), null, 'deleted round must not be carried by fresh stall-book');

  // SQLite reuses the pruned rowid 1; raw SQL insert (no indexRoundCensus call)
  const r2 = makeContract(2, 1);
  const a2 = put.run(r2.rid, r2.bytes);
  assert.equal(Number(a2.lastInsertRowid), Number(a1.lastInsertRowid), 'SQLite reused the pruned rowid');
  fillRoundCensusAll(s.db);
  s.duty.delete(r1.ridHex);
  s.duty.add(r2.ridHex);

  assert.deepEqual(roundsOfRoot(s.db, s.rootHex).map((r) => [r.n, toHex(r.round_id)]), [[1, r2.ridHex]]);
  const want = { root: s.rootHex, roundId: r2.ridHex, h3: H - 4 };
  assert.deepEqual(await s.carriedOf(book), want, 'persisted book must carry from reused rowid');
  assert.deepEqual(await s.carriedOf(s.makeBook()), want, 'fresh book must carry from reused rowid');

  // Also via indexRoundCensus replacing a stale row at n
  const r3 = makeContract(3, 2);
  s.db.prepare('DELETE FROM rounds WHERE rowid = 1').run();
  const a3 = put.run(r3.rid, r3.bytes);
  assert.equal(Number(a3.lastInsertRowid), 1);
  indexRoundCensus(s.db, a3.lastInsertRowid);
  s.duty.delete(r2.ridHex);
  s.duty.add(r3.ridHex);
  s.setClaims([2]);
  assert.deepEqual(roundsOfRoot(s.db, s.rootHex), []);
  assert.deepEqual(roundsOfRoot(s.db, toHex(rootBytes(2))).map((r) => [r.n, toHex(r.round_id)]), [[1, r3.ridHex]]);
  assert.deepEqual(await s.carriedOf(book), { root: toHex(rootBytes(2)), roundId: r3.ridHex, h3: H - 4 });
  assert.deepEqual(await s.carriedOf(s.makeBook()), { root: toHex(rootBytes(2)), roundId: r3.ridHex, h3: H - 4 });
});

test('#5831 repaired unparseable contract is re-indexed and carried', async () => {
  const s = setup(1);
  const r1 = makeContract(1, 1);
  s.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, new Uint8Array([1, 2, 3]));
  fillRoundCensusAll(s.db);
  s.duty.add(r1.ridHex);

  const book = s.makeBook();
  assert.equal(roundsOfRoot(s.db, s.rootHex).length, 0);
  assert.equal(await s.carriedOf(book), null);

  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(r1.bytes, r1.rid);
  fillRoundCensusAll(s.db);

  assert.deepEqual(roundsOfRoot(s.db, s.rootHex).map((r) => [r.n, toHex(r.round_id), r.height]), [[1, r1.ridHex, H - 3]]);
  const want = { root: s.rootHex, roundId: r1.ridHex, h3: H - 4 };
  assert.deepEqual(await s.carriedOf(book), want, 'persisted book must carry from repaired contract');
  assert.deepEqual(await s.carriedOf(s.makeBook()), want, 'fresh book must carry from repaired contract');
});

test('#5831 replaced contract drops the old root and carries from the new root', async () => {
  const s = setup(1);
  const r1 = makeContract(1, 1, H - 3);
  const r2 = makeContract(2, 2, H - 2);
  s.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, r1.bytes);
  fillRoundCensusAll(s.db);
  s.duty.add(r1.ridHex);

  const book = s.makeBook();
  assert.deepEqual(await s.carriedOf(book), { root: s.rootHex, roundId: r1.ridHex, h3: H - 4 });

  // Replace r1's contract bytes in place with r2's contract (different root and censusHeight)
  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(r2.bytes, r1.rid);
  fillRoundCensusAll(s.db);

  const root2Hex = toHex(rootBytes(2));
  assert.deepEqual(roundsOfRoot(s.db, s.rootHex), [], 'old root must be dropped from round_census');
  assert.deepEqual(roundsOfRoot(s.db, root2Hex).map((r) => [r.n, toHex(r.round_id), r.height]), [[1, r1.ridHex, H - 2]]);

  assert.equal(await s.carriedOf(book), null, 'persisted book must stop carrying via old root');
  assert.equal(await s.carriedOf(s.makeBook()), null, 'fresh book must stop carrying via old root');

  s.setClaims([2]);
  const want = { root: root2Hex, roundId: r1.ridHex, h3: H - 4 };
  assert.deepEqual(await s.carriedOf(book), want, 'persisted book must carry via new root');
  assert.deepEqual(await s.carriedOf(s.makeBook()), want, 'fresh book must carry via new root');
});

test('#5831 triggers are created by openStore on existing stores and stay idempotent across opens', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc5831-'));
  const path = join(dir, 'node.db');
  const old = new DatabaseSync(path);
  old.exec('CREATE TABLE rounds (round_id BLOB PRIMARY KEY, contract BLOB NOT NULL, state INTEGER NOT NULL DEFAULT 0, opened_ms INTEGER NOT NULL, closed_ms INTEGER)');
  const r1 = makeContract(1, 1);
  old.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, r1.bytes);
  old.close();

  const triggerNames = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'round_census_%' ORDER BY name").all().map((r) => r.name);
  for (let i = 0; i < 2; i++) {
    const db = openStore(path);
    assert.deepEqual(triggerNames(db), ['round_census_insert', 'round_census_update']);
    db.close();
  }
});

test('#5831 indexRoundCensus replaces an existing row for n even when root differs', () => {
  const db = openStore(':memory:');
  const r1 = makeContract(1, 1);
  const r2 = makeContract(2, 2);
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, r1.bytes);
  // Seed a stale row at n = 1 with root 9
  db.prepare('INSERT INTO round_census (root, n, round_id, height, version) VALUES (?, 1, ?, ?, ?)').run(rootBytes(9), r2.rid, Buffer.alloc(4), Buffer.from([0, 40]));
  indexRoundCensus(db, 1);
  assert.deepEqual(roundsOfRoot(db, toHex(rootBytes(9))), []);
  assert.deepEqual(roundsOfRoot(db, toHex(rootBytes(1))).map((r) => [r.n, toHex(r.round_id), r.height]), [[1, r1.ridHex, H - 3]]);
});

test('#5831 a contract write-in that keeps root, height and version leaves the census row and the stall cache alone', async () => {
  const s = setup(1);
  const r1 = makeContract(1, 1, H - 3);
  const same = makeContract(2, 1, H - 3);
  s.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, r1.bytes);
  fillRoundCensusAll(s.db);
  s.duty.add(r1.ridHex);
  s.db.exec(`CREATE TEMP TABLE census_writes (n INTEGER);
    CREATE TEMP TRIGGER census_write_seen AFTER DELETE ON main.round_census BEGIN INSERT INTO census_writes VALUES (OLD.n); END;`);
  const writes = () => s.db.prepare('SELECT count(*) AS k FROM census_writes').get().k;

  const book = s.makeBook();
  const want = { root: s.rootHex, roundId: r1.ridHex, h3: H - 4 };
  assert.deepEqual(await s.carriedOf(book), want);

  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(same.bytes, r1.rid);
  assert.equal(writes(), 0, 'a write-in that keeps the census fields rewrites no census row');
  assert.deepEqual(await s.carriedOf(book), want);

  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(makeContract(3, 2, H - 3).bytes, r1.rid);
  assert.equal(writes(), 1, 'a write-in that changes the root rewrites its census row');
});

test('#5831 a write-in that changes only the census height or only the version is re-indexed', () => {
  const s = setup(1);
  const r1 = makeContract(1, 1, H - 3);
  s.db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(r1.rid, r1.bytes);
  fillRoundCensusAll(s.db);
  const listed = () => roundsOfRoot(s.db, s.rootHex).map((r) => [r.n, toHex(r.round_id), r.height]);
  assert.deepEqual(listed(), [[1, r1.ridHex, H - 3]]);

  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(makeContract(1, 1, H - 1).bytes, r1.rid);
  assert.deepEqual(listed(), [[1, r1.ridHex, H - 1]], 'a new census height is what the census lists');

  const unspoken = Uint8Array.from(r1.bytes); unspoken[1] = 0xff; unspoken[2] = 0xff;
  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(unspoken, r1.rid);
  assert.deepEqual(listed(), [], 'a version this build does not speak leaves the census');
  s.db.prepare('UPDATE rounds SET contract = ? WHERE round_id = ?').run(r1.bytes, r1.rid);
  assert.deepEqual(listed(), [[1, r1.ridHex, H - 3]], 'and the version back brings the round back');
});
