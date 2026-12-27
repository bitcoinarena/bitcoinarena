// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4784 (CPU profile of seat 1 (the seat host)'s restart, 2026-12-14 06:46-06:52Z): a start's first passes each held the seat's thread for
// tens of seconds - the seating agent's first index over every row of the rounds table, the head-to-head auditor's and the drawn attestor's
// first reads of their windows (one .all() each), and the season's shares backfill planning the same 440 rounds at every start, none ever
// filled - while /identity and every peer's ask waited (512 connections queued). Each now reads a page (or plans a round) a turn, with the
// loop free between, and the backfill plans a round it could not fill again only a day later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as seating from '../src/seating-agent.js';
import { rowsCatchUp, firstRowidOpenedAfter, pageReads, ROUNDS_PAGE } from '../src/rows-catch-up.js';
import { LockSettlement } from '../src/settlement.js';
import { openStore } from '../src/store.js';
import { encodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { contractFor } from './window-fixture.js';

const nodes = Array.from({ length: 9 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, pubkey: schnorr.getPublicKey(secret), endpoint: `http://seat-${i}` }; });
const INDEX_PAGE = seating.INDEX_PAGE ?? 1024;

test('#4784 the seating agent\'s first index lets the loop go between its pages', async () => {
  const START = 30n * 86400000n, now = Number(START) - 150000;
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE rounds (round_id BLOB, contract BLOB)');
  const base = contractFor(nodes.slice(0, 7).map((n) => n.pubkey));
  const put = db.prepare('INSERT INTO rounds (round_id, contract) VALUES (?, ?)');
  const total = 4 * INDEX_PAGE + 10;
  for (let i = 0; i < total; i++) { const c = { ...base, startTimeMs: START - 10n * 86400000n - BigInt(i) }; put.run(roundIdOf(c), encodeRoundContract(c)); }
  let pages = 0;
  pageReads.onPage = (name) => { if (name === 'seating-index') pages++; };   // kanban #5107: the pass's pages by its name, not its SQL
  const round = { db, pubkey: nodes[0].pubkey, get: () => null };
  const agent = seating.seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn: [] }) }, sign: (m) => schnorr.sign(m, nodes[0].secret),
    verify: () => true, fetcher: async () => new Response('{}', { status: 200 }), nowMs: () => now });
  let pagesWhenOtherWorkRan = null;
  setImmediate(() => { pagesWhenOtherWorkRan = pages; });
  try { await agent.tick(); } finally { pageReads.onPage = null; }
  assert.ok(pages >= 5, `the index read ${pages} pages`);
  assert.ok(pagesWhenOtherWorkRan !== null && pagesWhenOtherWorkRan < pages, `other work ran only after all ${pages} pages (at ${pagesWhenOtherWorkRan})`);
});

test('#4784 rowsCatchUp: a table of one page is read in the first step; a longer one a page a turn, then every step reads what is new', async () => {
  const small = []; let at = 0;
  const one = rowsCatchUp(() => { small.push(at++); return false; });
  assert.equal(one.step(), true);
  assert.deepEqual(small, [0]);

  let left = 5, read = 0;
  const long = rowsCatchUp(() => { read++; left = Math.max(0, left - 1); return left > 0; });
  assert.equal(long.step(), false, 'caught up in one turn');
  assert.equal(read, 1, 'more than one page read in the pass\'s own turn');
  let readWhenOtherWorkRan = null;
  setImmediate(() => { readWhenOtherWorkRan = read; });
  await long.running;
  assert.equal(read, 5);
  assert.ok(readWhenOtherWorkRan < 5, 'no other work ran while it caught up');
  assert.equal(long.step(), true);
  left = 2;   // new rows: read in the step's own turn, as before
  long.step();
  assert.equal(left, 0);
});

test('#4784 firstRowidOpenedAfter: the row before the first opened after the cut', () => {
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  for (let i = 1; i <= 50; i++) put.run(new Uint8Array(32).fill(i), new Uint8Array(1), i * 1000);
  assert.equal(firstRowidOpenedAfter(db, 30500), 30);
  assert.equal(firstRowidOpenedAfter(db, 0), 0);
  assert.equal(firstRowidOpenedAfter(db, 999999), 50, 'none opened after it: from the last row on');
  db.close();
});

// kanban #5530: the rowid MIN(rowid) gave, without reading the table up to it
test('#5530 firstRowidOpenedAfter: the same rowid as MIN(rowid) - at the first page\'s edge, out of time order, with gaps, with and without the index', () => {
  const former = (db, ms) => {
    const r = db.prepare('SELECT MIN(rowid) AS n FROM rounds WHERE opened_ms > ?').get(ms);
    if (r.n !== null) return Math.max(0, r.n - 1);
    return db.prepare('SELECT MAX(rowid) AS n FROM rounds').get().n ?? 0;
  };
  const db = openStore(':memory:');
  const same = (cuts, what) => { for (const ms of cuts) assert.equal(firstRowidOpenedAfter(db, ms), former(db, ms), `${what}, cut ${ms}`); };
  same([0, 5, null], 'empty');
  const put = db.prepare('INSERT INTO rounds (rowid, round_id, contract, state, opened_ms) VALUES (?, ?, ?, 0, ?)');
  const add = (rowid, ms) => put.run(rowid, Buffer.from(String(rowid).padStart(32, '0')), new Uint8Array(1), ms);
  add(7, 100);
  same([99, 100, 101], 'one row');
  // two pages of rows and more, rowids with gaps, times not in rowid order, many equal
  for (let i = 1; i <= 2 * ROUNDS_PAGE + 10; i++) add(7 + 3 * i, 1000 + 10 * Math.floor(i / 4) - (i % 3 === 0 ? 500 : 0));
  add(100000, 99000);
  const at = (nth) => db.prepare('SELECT opened_ms AS ms FROM rounds ORDER BY rowid LIMIT 1 OFFSET ?').get(nth - 1).ms;
  const cuts = [-1, 100, 999, at(ROUNDS_PAGE - 1), at(ROUNDS_PAGE), at(ROUNDS_PAGE + 1), at(ROUNDS_PAGE + 1) - 1, at(2 * ROUNDS_PAGE), 98999, 99000, 1e15, null];
  same(cuts, 'as opened');
  db.exec('ANALYZE');
  same(cuts, 'analyzed');
  db.prepare('DELETE FROM rounds WHERE rowid BETWEEN ? AND ?').run(1, 3000);
  same(cuts, 'first rows deleted');
  db.exec('DROP INDEX rounds_by_opened');
  same(cuts, 'no index');
  db.close();
});

test('#5530 firstRowidOpenedAfter reads a page of rows at most, then the opened_ms index alone', () => {
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  for (let i = 1; i <= 3 * ROUNDS_PAGE; i++) put.run(Buffer.from(String(i).padStart(32, '0')), new Uint8Array(1), i * 1000);
  const prepare = db.prepare.bind(db);
  // openStore keeps each compiled statement: the stage in the text, so no plan is one compiled before it
  const plansOf = (cut, stage) => {
    const ran = [];
    db.prepare = (sql) => { ran.push(sql); return prepare(sql); };
    firstRowidOpenedAfter(db, cut);
    db.prepare = prepare;
    return ran.map((sql) => prepare(`EXPLAIN QUERY PLAN ${sql} -- ${stage}`).all(...Array(sql.split('?').length - 1).fill(1)).map((r) => r.detail).join(' / '));
  };
  for (const stage of ['as opened', 'analyzed']) {
    if (stage === 'analyzed') db.exec('ANALYZE');
    const near = plansOf(0, stage);
    assert.equal(near.length, 1, `${stage}: a cut before the first row reads no index range: ${near}`);
    assert.match(near[0], /^CO-ROUTINE .* \/ SCAN rounds \/ SCAN /, stage);
    const far = plansOf(2 * ROUNDS_PAGE * 1000, stage);
    assert.equal(far.length, 2, `${stage}: ${far}`);
    assert.equal(far[1], 'SEARCH rounds USING COVERING INDEX rounds_by_opened (opened_ms>?)', stage);
  }
  db.close();
});

test('#4784 the shares backfill plans a round it could not fill again only a day later, one round a turn', async () => {
  const db = openStore(':memory:');
  let now = 10 * 86400000;
  for (let i = 1; i <= 6; i++) db.prepare("INSERT INTO lock_settlement_shares (round_id, shares) VALUES (?, '[]')").run(Buffer.from(new Uint8Array(32).fill(i)));
  let planned = 0, plannedWhenOtherWorkRan = null;
  const fake = {
    round: { db, now: () => now, lockSettlementMoves: () => ({ payouts: 1 }), putLockSettlementShares: () => { throw new Error('nothing fills here'); } },
    planOf: async () => { planned++; return { ok: true, plan: { payouts: [{}], stakeShares: [] } }; },
  };
  setImmediate(() => { plannedWhenOtherWorkRan = planned; });
  assert.equal(await LockSettlement.prototype.backfillShares.call(fake), 0);
  assert.equal(planned, 6);
  assert.ok(plannedWhenOtherWorkRan !== null && plannedWhenOtherWorkRan < 6, 'no other work ran between the rounds planned');
  // the next start, an hour later: none planned again
  now += 3600000;
  await LockSettlement.prototype.backfillShares.call(fake);
  assert.equal(planned, 6, 'a round planned an hour ago without filling was planned again');
  // a day later: each planned again
  now += 86400000;
  await LockSettlement.prototype.backfillShares.call(fake);
  assert.equal(planned, 12);
  db.close();
});

test('#4784 a start\'s head-to-head due pass reads its window a page per statement, not every row of it in one', async () => {
  const { serve } = await import('../src/server.js');
  const db = openStore(':memory:');
  const now = Date.now();
  const base = contractFor(nodes.slice(0, 7).map((n) => n.pubkey));
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  for (let i = 0; i < 3000; i++) { const c = { ...base, startTimeMs: BigInt(now) + 7200000n + BigInt(i) }; put.run(roundIdOf(c), encodeRoundContract(c), now - 1000); }
  let most = 0, reads = 0;
  // kanban #5107: the head-to-head due pass's pages, by its name (rows-catch-up.js roundsFollower) - not a Proxy matched on its SQL text
  pageReads.onPage = (name, rows) => { if (name !== 'h2h-due') return; reads++; most = Math.max(most, rows.length); };
  const b = await serve(db, { plugins: [], port: 0 });
  try {
    for (const stop = Date.now() + 8000; Date.now() < stop && reads < 1; await new Promise((r) => setTimeout(r, 100))) { /* the first passes */ }
    assert.ok(reads > 0, 'no due pass read the rounds');
    assert.ok(most <= 1024, `one statement handed back ${most} rows`);
  } finally { pageReads.onPage = null; await b.close(); db.close(); }
});
