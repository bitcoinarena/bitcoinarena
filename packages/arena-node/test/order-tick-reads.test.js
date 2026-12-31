// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ORDER-BATCH TICK AND THE ROWS IT READS (order-tick-rounds.js): only the orders and book events added since its last look, the rounds
// in round id order, a round past its book sync let go, and back while a batch of it waits for a certificate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { wait } from './window-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const rid = (n) => { const b = Buffer.alloc(32); b.writeUInt32BE(n, 28); return b; };
const PUT_ORDER = "INSERT INTO market_orders (order_id, round_id, body, received_ms, batch) VALUES (?, ?, '', 1, NULL)";
const contractClosingAt = (ms) => encodeRoundContract({ networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7,
  settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n,
  entryCloseMs: BigInt(ms), objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: new Uint8Array(32), stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), stakeMsat: 10000n, bondMinSats: 50000n,
  blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [], protocolVersion: 3 });

/** A seat whose order-batch tick runs every 20 ms; `ticked(n)` waits for n more of its ticks. */
async function tickingSeat(db) {
  let ticks = 0;
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (sql.includes('FROM market_batches WHERE certificate IS NULL')) { const all = st.all.bind(st); st.all = (...a) => { ticks += 1; return all(...a); }; }
    return st;
  };
  const seat = await serve(db, { port: 0, orderBatchMs: 20 });
  // a tick reads in one synchronous step with the count, so a count that moved on means the reads are made
  const ticked = async (n) => { const want = ticks + n, end = Date.now() + 10000; while (ticks < want) { assert.ok(Date.now() < end, 'the order-batch tick stopped'); await wait(5); } };
  return { seat, ticked, ticks: () => ticks };
}

test('the order-batch tick reads only the orders added since its last look, not every order again', async () => {
  const db = openStore(':memory:');
  let rows = 0;
  const prepare = db.prepare.bind(db);
  // every row answered by any statement over the two tables
  db.prepare = (sql) => {
    const st = prepare(sql);
    if (!/FROM (market_orders|market_book_events)\b/.test(sql)) return st;
    const all = st.all.bind(st), get = st.get.bind(st), iterate = st.iterate.bind(st);
    st.all = (...a) => { const r = all(...a); rows += r.length; return r; };
    st.get = (...a) => { const r = get(...a); if (r !== undefined) rows += 1; return r; };
    st.iterate = function* counted(...a) { for (const r of iterate(...a)) { rows += 1; yield r; } };
    return st;
  };
  const { seat, ticked, ticks } = await tickingSeat(db);
  try {
    const put = prepare(PUT_ORDER);
    for (let i = 0; i < 200; i += 1) put.run(`order ${i}`, rid(i));
    await ticked(2);
    assert.ok(rows >= 200, `the tick read the 200 rounds (${rows} rows)`);
    rows = 0;
    put.run('one more', rid(200));
    await ticked(3);
    assert.ok(rows >= 1 && rows <= 10, `three ticks after one new order read ${rows} rows`);
    rows = 0;
    const from = ticks();
    await ticked(3);
    assert.ok(rows <= ticks() - from, `${ticks() - from} quiet ticks read ${rows} rows: the row last read, and nothing again`);
  } finally { await seat.close(); }
});

test('the order-batch tick reads a just-closed round\'s book from the other seats once, and not one closed over an hour ago', async () => {
  const db = openStore(':memory:');
  const { seat, ticked } = await tickingSeat(db);
  try {
    const contracts = new Map([[toHex(rid(1)), contractClosingAt(Date.now() - 60000)], [toHex(rid(2)), contractClosingAt(Date.now() - 2 * 3600000)]]);
    const get = seat.round.get.bind(seat.round);
    seat.round.get = (id) => { const contract = contracts.get(toHex(new Uint8Array(id))); return contract ? { contract } : get(id); };
    const synced = [];
    seat.orderBook.sync = async (id) => { synced.push(toHex(id)); };
    const put = db.prepare(PUT_ORDER);
    put.run('a', rid(1)); put.run('b', rid(2));
    await ticked(3);
    put.run('late', rid(1));
    await ticked(3);
    assert.deepEqual(synced, [toHex(rid(1))]);
  } finally { await seat.close(); }
});

/** The rounds `rounds.look` answers with those waiting, as their numbers. */
const looked = (rounds, ...waiting) => lookedAt(rounds, 1000, ...waiting);
const lookedAt = (rounds, at, ...waiting) => rounds.look(new Map(waiting.map((n) => [toHex(rid(n)), new Uint8Array(rid(n))])), at)
  .map((r) => { assert.equal(toHex(r.rid), r.hex); return Buffer.from(r.rid).readUInt32BE(28); });

test('the tick\'s rounds: in id order; one let go stays out through a late order and is back at its place while a batch of it waits', async () => {
  const { orderTickRounds } = await import('../src/order-tick-rounds.js');
  const db = openStore(':memory:');
  const put = db.prepare(PUT_ORDER);
  const rounds = orderTickRounds(db);
  put.run('a', rid(3)); put.run('b', rid(1));
  db.prepare("INSERT INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES ('c', ?, 'sell', 'x', '{}', 1, NULL)").run(rid(2));
  assert.deepEqual(looked(rounds), [1, 2, 3]);
  put.run('d', rid(0));
  assert.deepEqual(looked(rounds, 9), [0, 1, 2, 3, 9], 'a new row takes its place; a waiting round with no row comes last');
  rounds.letGo(toHex(rid(1)), 1000);
  put.run('e', rid(1));
  assert.deepEqual(looked(rounds), [0, 2, 3], 'a late order does not bring it back');
  assert.deepEqual(looked(rounds, 1), [0, 1, 2, 3], 'a waiting batch does, at its place');
  assert.deepEqual(looked(rounds), [0, 1, 2, 3], 'and it stays until let go again');
});

test('the tick\'s rounds: one let go while the clock ran ahead is back once the clock is put right', async () => {
  const { orderTickRounds } = await import('../src/order-tick-rounds.js');
  const db = openStore(':memory:');
  const put = db.prepare(PUT_ORDER);
  const rounds = orderTickRounds(db);
  put.run('a', rid(1)); put.run('b', rid(2));
  assert.deepEqual(lookedAt(rounds, 1000), [1, 2]);
  rounds.letGo(toHex(rid(2)), 1000);
  rounds.letGo(toHex(rid(1)), 9000);
  assert.deepEqual(lookedAt(rounds, 9000), []);
  assert.deepEqual(lookedAt(rounds, 1500), [1, 2], 'both are looked at again, and the tick lets go of the closed one');
  rounds.letGo(toHex(rid(2)), 1500);
  assert.deepEqual(lookedAt(rounds, 1600), [1]);
});

test('the tick\'s rounds: orders deleted and their rowids given out again are read, and a table emptied', async () => {
  const { orderTickRounds } = await import('../src/order-tick-rounds.js');
  const db = openStore(':memory:');
  const put = db.prepare(PUT_ORDER);
  const rounds = orderTickRounds(db);
  put.run('a', rid(1)); put.run('b', rid(2)); put.run('c', rid(3));
  assert.deepEqual(looked(rounds), [1, 2, 3]);
  db.exec("DELETE FROM market_orders WHERE order_id = 'c'");
  put.run('d', rid(4));   // takes c's rowid: the table's last rowid is what it was
  assert.deepEqual(looked(rounds), [1, 2, 4]);
  db.exec('DELETE FROM market_orders');
  assert.deepEqual(looked(rounds), []);
  put.run('e', rid(5));
  assert.deepEqual(looked(rounds), [5]);
});

for (const table of ['market_orders', 'market_book_events']) {
  test(`the tick's rounds: a whole read again that fails at ${table} loses none, the next look has them all`, async () => {
    const { orderTickRounds } = await import('../src/order-tick-rounds.js');
    const db = openStore(':memory:'), prepare = db.prepare.bind(db);
    let fails = false;
    db.prepare = (sql) => {
      const st = prepare(sql);
      return sql === `SELECT DISTINCT round_id FROM ${table}` ? { iterate: () => { if (fails) { fails = false; throw new Error('disk I/O error'); } return st.iterate(); } } : st;
    };
    const rounds = orderTickRounds(db);
    db.prepare(PUT_ORDER).run('a', rid(1)); db.prepare(PUT_ORDER).run('b', rid(2));
    db.prepare("INSERT INTO market_book_events (event_id, round_id, kind, entry_id, body, received_ms, batch) VALUES ('c', ?, 'sell', 'x', '{}', 1, NULL)").run(rid(3));
    assert.deepEqual(lookedAt(rounds, 1000), [1, 2, 3]);
    rounds.letGo(toHex(rid(2)), 9000);
    fails = true;
    assert.throws(() => lookedAt(rounds, 1500), /disk I\/O error/);
    assert.deepEqual(lookedAt(rounds, 1600), [1, 2, 3]);
  });
}

test('a timer that fires before the round clock is at the cutoff waits the rest: each turn is led once (kanban #7994)', { timeout: 60000 }, async () => {
  const db = openStore(':memory:');
  let lag = 0, held = null;
  const seat = await serve(db, { port: 0, orderBatchMs: 500, roundClock: () => held ?? Date.now() - lag });
  const turns = [];   // the turn each tick asks about, for the one round with an order
  const leads = seat.orderBook.leads.bind(seat.orderBook);
  seat.orderBook.leads = (r, k) => { turns.push(k); return leads(r, k); };
  const ticked = async (n) => { const end = Date.now() + 15000; while (turns.length < n) { assert.ok(Date.now() < end, `the order-batch tick stopped after ${turns.length}`); await wait(5); } };
  try {
    db.prepare(PUT_ORDER).run('one', rid(1));
    await ticked(2);
    lag = 20;   // the timer under way now fires 20 ms before the round clock is at its cutoff
    await ticked(5);
    assert.deepEqual(turns.slice(0, 5), [0, 1, 2, 3, 4].map((i) => turns[0] + i), 'turns in a row, none twice');
    held = Date.now() - lag;   // a clock that stands still is not waited for without end
    await ticked(turns.length + 2);
  } finally { await seat.close(); }
});
