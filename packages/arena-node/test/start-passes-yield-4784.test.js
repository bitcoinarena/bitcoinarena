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
import { rowsCatchUp, firstRowidOpenedAfter } from '../src/rows-catch-up.js';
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
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => { const st = prepare(sql); if (!/FROM rounds WHERE rowid/.test(sql)) return st; const all = st.all.bind(st); st.all = (...a) => { pages++; return all(...a); }; return st; };
  const round = { db, pubkey: nodes[0].pubkey, get: () => null };
  const agent = seating.seatingAgent({ round, roster: { committeeFor: () => ({ ok: true, drawn: [] }) }, sign: (m) => schnorr.sign(m, nodes[0].secret),
    verify: () => true, fetcher: async () => new Response('{}', { status: 200 }), nowMs: () => now });
  let pagesWhenOtherWorkRan = null;
  setImmediate(() => { pagesWhenOtherWorkRan = pages; });
  await agent.tick();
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

test('#4784 firstRowidOpenedAfter: the row before the first opened after the cut, from the index alone', () => {
  const db = openStore(':memory:');
  const put = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)');
  for (let i = 1; i <= 50; i++) put.run(new Uint8Array(32).fill(i), new Uint8Array(1), i * 1000);
  assert.equal(firstRowidOpenedAfter(db, 30500), 30);
  assert.equal(firstRowidOpenedAfter(db, 0), 0);
  assert.equal(firstRowidOpenedAfter(db, 999999), 50, 'none opened after it: from the last row on');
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
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/rowid AS n, round_id, contract FROM rounds WHERE rowid > \?/.test(sql)) return st;   // the head-to-head due pass's read
    return new Proxy(st, { get: (t, k) => (k === 'all' ? (...a) => { const r = t.all(...a); reads++; most = Math.max(most, r.length); return r; } : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
  };
  const b = await serve(db, { plugins: [], port: 0 });
  try {
    for (const stop = Date.now() + 8000; Date.now() < stop && reads < 1; await new Promise((r) => setTimeout(r, 100))) { /* the first passes */ }
    assert.ok(reads > 0, 'no due pass read the rounds');
    assert.ok(most <= 1024, `one statement handed back ${most} rows`);
  } finally { await b.close(); db.close(); }
});
