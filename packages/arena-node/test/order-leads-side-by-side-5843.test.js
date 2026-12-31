// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT LEADS EACH ROUND'S ORDER BATCH IN ITS OWN TURN (kanban #5843). Seven real seats and the real 500 ms timer; TURNS are counted, not ms.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER } from './window-fixture.js';
import { skipTo, skipBy, testNow, holdClock, releaseClock } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { orderLeadTurns, batchWaits, MAX_LEADS_AT_ONCE, PENDING_AFTER_CLOSE_MS } from '../src/order-lead-turns.js';
process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';

const B = 500, OTHERS = 12, TURNS = 21;
const sleep = (t) => new Promise((r) => setTimeout(r, t));
const kOf = () => Math.floor((testNow() - 100) / B) - 1;   // the turn a tick at this instant takes
const until = async (what, ok, ms = 30000) => { const t0 = Date.now(); while (!ok()) { assert.ok(Date.now() - t0 < ms, `not seen: ${what}`); await sleep(20); } };

async function standRound(kind) {
  const G = testAttestedGame({ name: `btc-updown-15m-5843-${kind}`, outcomes: [...UP_DOWN_OUTCOMES] });
  const round = { gameId: G.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), entryCloseMs: 900000n };
  const endMs = testNow() + 1800000;
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, endMs, round,
    serveOpts: { plugins: [NEXTBLOCK, G.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchMs: B, orderBatchTimer: true } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  // ticks and cutoffs on one phase, as live
  skipBy((B - (((testNow() - Date.now()) % B) + B) % B) % B);
  let name = 0;
  const order = (r, side, cents) => lockAndPlay(r, { ...LOSER, name: `s${kind}-${++name}`, key: b32(40 + name), worldSecret: b32(0) },
    { noMarks: true, pick: side, order: { price: BigInt(cents) * 1000n } });
  const pair = async (r) => [await order(r, YES, 60), await order(r, NO, 60)].map((x) => toHex(x.eid));
  return { w, pair };
}

/** The order ids of every certified batch of the round, on every seat: order id -> the batch numbers that trade it. */
function tradedIn(w) {
  const by = new Map();
  for (const d of w.nodes) {
    for (const row of d.orderBook.db.prepare('SELECT k, record FROM market_batches WHERE round_id = ? AND certificate IS NOT NULL').all(Buffer.from(w.rid))) {
      for (const id of JSON.parse(String(row.record)).orders || []) by.set(id, (by.get(id) || new Set()).add(Number(row.k)));
    }
  }
  return by;
}

/** Every request a seat makes to the hanging seat is answered by nothing until the caller gives up. */
function hang(nodes, bad) {
  const base = `http://127.0.0.1:${bad.port}`;
  bad.orderBook.leads = () => false;
  for (const d of nodes) {
    if (d === bad) continue;
    const f = d.orderBook.fetcher;
    d.orderBook.fetcher = (u, o = {}) => (u.startsWith(base)
      ? new Promise((_, no) => o.signal?.addEventListener('abort', () => no(new Error('timeout')), { once: true }))
      : f(u, o));
  }
}

/**
 * Further open rounds every seat leads in its own turns, empty, sorted before the tested one: the tested round's contract under other ids
 * (a turn order of their own), each with one order row no batch ever takes.
 */
function furtherRounds(nodes, rid, n) {
  const fakes = Array.from({ length: n }, (_, j) => Buffer.from(b32(0).map((_, i) => (i === 31 ? j + 1 : 0))));
  const at = (r) => fakes.findIndex((x) => x.equals(Buffer.from(r)));
  for (const d of nodes) {
    const ob = d.orderBook;
    const get = ob.round.get.bind(ob.round), leads = ob.leads.bind(ob), peers = ob.peersFor, keys = ob.peerKeysOf;
    ob.round.get = (r) => (at(r) >= 0 ? get(rid) : get(r));
    ob.leads = (r, k) => leads(rid, at(r) >= 0 ? Number(k) + at(r) + 1 : k);
    ob.peersFor = (r) => peers(at(r) >= 0 ? rid : r);
    ob.peerKeysOf = (r) => keys(at(r) >= 0 ? rid : r);
    const cols = ob.db.prepare('PRAGMA table_info(market_orders)').all();
    for (const f of fakes) {
      const v = cols.map((c) => (c.name === 'round_id' ? f : c.name === 'order_id' ? f.toString('hex') : c.name === 'received_ms' ? 9e15
        : c.name === 'batch' ? null : c.notnull ? (c.type === 'BLOB' ? Buffer.alloc(32) : c.type === 'TEXT' ? '' : 0) : null));
      ob.db.prepare(`INSERT INTO market_orders (${cols.map((c) => c.name)}) VALUES (${cols.map(() => '?')})`).run(...v);
    }
  }
  return fakes;
}

test('12 further open rounds and one seat that hangs: the tested round is led at every turn of its leader', { timeout: 170000 }, async (t) => {
  const { w, pair } = await standRound('side');
  t.after(() => w.close());
  furtherRounds(w.nodes, w.rid, OTHERS);
  const bad = w.nodes[6], good = w.nodes.slice(0, 6);
  hang(w.nodes, bad);
  const led = new Map(), tested = toHex(w.rid), asked = [];
  for (const d of good) {
    const leads = d.orderBook.leads;
    d.orderBook.leads = (rid, k) => { if (toHex(rid) === tested) asked.push([good.indexOf(d), k, testNow()]); return leads(rid, k); };
  }
  let others = 0;
  for (const d of good) {
    const lead = d.orderBook.lead.bind(d.orderBook);
    d.orderBook.lead = (rid, k, o) => { if (toHex(rid) === tested) led.set(k, d); else others++; return lead(rid, k, o); };
  }
  await sleep(2000);
  const ids = [...await pair(w)];   // before the count: making an entry holds the event loop, the ticks of all seven seats with it
  await sleep(1500);
  const from = kOf() + 1, to = from + TURNS - 1;
  await until('the last counted turn', () => kOf() > to + 1);
  const missed = [];
  for (let k = from; k <= to; k++) if (good.some((d) => d.orderBook.leads(w.rid, k)) && !led.has(k)) missed.push(k - from);
  // for a missed turn: what each seat's tick asked around it, as [turn - missed one, ms after the missed one's cutoff]
  for (const m of missed) {
    const k = from + m;
    console.log('missed', m, JSON.stringify(good.map((_, i) => asked.filter((a) => a[0] === i && Math.abs(a[1] - k) <= 2).map((a) => [a[1] - k, a[2] - (k + 1) * B]))));
  }
  assert.ok(others >= OTHERS, `the further rounds were led too: ${others}`);
  assert.deepEqual(missed, [], `turns of a well seat on which the tested round was not led (of ${TURNS})`);
  await until('the pair in a batch', () => ids.every((id) => tradedIn(w).has(id)));
  for (const id of ids) assert.equal(tradedIn(w).get(id).size, 1, 'one batch for each order');
});

test('two batches of one round in flight at once: no order is traded in both', { timeout: 170000 }, async (t) => {
  const { w, pair } = await standRound('two');
  t.after(() => w.close());
  hang(w.nodes, w.nodes[6]);
  for (const d of w.nodes) d.orderBook.leads = () => false;   // the tick leads nothing: the two leads here are called by hand
  const first = await pair(w);
  const leaderOf = (k) => w.nodes.find((d) => Object.getPrototypeOf(d.orderBook).leads.call(d.orderBook, w.rid, k));
  // two turns in a row, both led by well seats
  let k = Math.floor(testNow() / B);
  while (leaderOf(k) === w.nodes[6] || leaderOf(k + 1) === w.nodes[6]) k++;
  holdClock();   // the first lead begins 100 ms after its cutoff, however long the second pair takes to make (kanban #8397)
  skipTo((k + 1) * B + 100);
  const second = await pair(w);
  releaseClock();
  console.log(`first turn ${k}, its cutoff ${testNow() - (k + 1) * B} ms ago`);
  const own = (d) => { delete d.orderBook.leads; return d; };
  let firstOver = false;
  const t0 = testNow();
  const one = own(leaderOf(k)).orderBook.lead(w.rid, k).then((r) => { firstOver = r; return r; });
  await sleep(50);
  skipTo((k + 2) * B + 100);
  assert.equal(firstOver, false, `the first lead is still in flight when the second begins: ${t0 - (k + 1) * B} ms after its cutoff, ${testNow() - t0} ms ago, ${JSON.stringify(firstOver)}`);
  const two = own(leaderOf(k + 1)).orderBook.lead(w.rid, k + 1);
  const got = await Promise.all([one, two]);
  assert.ok(got[0].ok && !got[0].empty, `the first batch holds orders: ${got[0].why || got[0].orderIds}`);
  assert.ok(first.every((id) => got[0].orderIds.includes(id)), 'the first pair is in the first batch');
  // a batch whose signatures came too late is decided by the leaders after it: the seats lead again until every order is in a certified one (kanban #8397)
  for (const d of w.nodes.slice(0, 6)) own(d);
  await until('all four orders in certified batches', () => [...first, ...second].every((id) => tradedIn(w).has(id)));
  const traded = tradedIn(w);
  for (const [id, ks] of traded) assert.equal(ks.size, 1, `order ${id.slice(0, 16)} is in batches ${[...ks]}`);
  assert.ok([...first, ...second].length === 4 && second.every((id) => !(got[0].orderIds || []).includes(id)), 'the second pair is not in the first batch');
});

/** The turns' own database: the two tables it reads. */
function book(holding = [], cancels = []) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE market_orders (order_id TEXT, round_id BLOB, batch INTEGER, received_ms INTEGER);'
    + 'CREATE TABLE market_book_events (round_id BLOB, kind TEXT, entry_id TEXT, batch INTEGER, received_ms INTEGER)');
  for (const t of holding) db.prepare('INSERT INTO market_orders VALUES (?, ?, NULL, 1)').run(`o${t.hex}`, Buffer.from(t.rid));
  for (const t of cancels) db.prepare("INSERT INTO market_book_events VALUES (?, 'cancel', ?, NULL, 1)").run(Buffer.from(t.rid), `o${t.hex}`);
  return db;
}
const turn = (i) => ({ rid: new Uint8Array(32).fill(i + 1), hex: (i + 1).toString(16).padStart(2, '0').repeat(32), pending: false });
const rounds = Array.from({ length: 20 }, (_, i) => turn(i));
const settle = () => new Promise((r) => setImmediate(r));

test('at most 16 leads run at once, 12 of them without orders: rounds with waiting orders first, empty ones last, the passed over first; said once a minute', async () => {
  let now = 1100;
  const begun = [], open = [], lines = [];
  const orderBook = { cutoffOf: (k) => (k + 1) * B, lead: (rid) => { begun.push(rid[0] - 1); return new Promise((r) => open.push(r)); } };
  const turns = orderLeadTurns({ orderBook, db: book([rounds[19]]), now: () => now, log: (l) => lines.push(l) });
  const endAll = async () => { for (const r of open.splice(0)) r({ ok: true, empty: true }); await settle(); };
  turns.start(rounds, 1);
  assert.equal(MAX_LEADS_AT_ONCE, 16);
  assert.deepEqual(begun.splice(0), [19, ...Array.from({ length: 12 }, (_, i) => i)], 'the round with orders first, the last places kept for such rounds');
  assert.match(lines[0], /13 leads run at once, the most allowed: 7 round\(s\) passed over/);
  turns.start(rounds, 2);
  assert.deepEqual(begun.splice(0), [19], 'only the round with orders still finds a place');
  assert.equal(lines.filter((l) => /most allowed/.test(l)).length, 1, 'said once');
  await endAll();
  turns.start(rounds, 3);
  // 19 holds orders; 12..18 were never led, so they are not empty ones; of the empty ones the rest follow
  assert.deepEqual(begun.splice(0).slice(0, 8), [19, 12, 13, 14, 15, 16, 17, 18], 'orders, then those not known as empty');
  await endAll();
  now += 60001;
  turns.start(rounds, 4);
  turns.start(rounds, 5);
  assert.equal(lines.filter((l) => /most allowed/.test(l)).length, 2, 'said again after a minute');
  await endAll();
});

test('a lead of a round with waiting orders that is refused, skipped or late is said once a round and minute', async () => {
  let now = 1100;
  const lines = [], answers = [];
  const orderBook = { cutoffOf: (k) => (k + 1) * B, lead: async () => answers.shift() || { ok: true, empty: true } };
  const [a, b] = rounds;
  const turns = orderLeadTurns({ orderBook, db: book([a]), now: () => now, log: (l) => lines.push(l) });
  const go = async (t, k, got) => { if (got) answers.push(got); turns.start([t], k); await settle(); };
  await go(b, 1, { ok: false, why: 'no' });
  assert.deepEqual(lines, [], 'a round without orders says nothing');
  await go(a, 1, { ok: false, why: 'no quorum' });
  await go(a, 1, { ok: false, why: 'no quorum' });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /batch 1: refused: no quorum/);
  now += 60001;
  await go(a, Math.floor(now / B) - 1, { ok: false, state: 'SKIPPED', why: 'the one before is open' });
  assert.match(lines[1], /: skipped: the one before is open/);
  now += 60001;
  await go(a, Math.floor((now - 501) / B) - 1);
  assert.match(lines[2], /its lead began \d+ ms after the cutoff/);
  now += 60001;
  await go(a, Math.floor(now / B) - 1, Promise.reject(new Error('store gone')));
  assert.match(lines[3], /refused: store gone/);
});

/** 60 turns of this seat with leads of four ticks each: round hex -> how often it was led. One of seven seats, as in a round's committee. */
async function ledIn({ of, holding, cancels }) {
  const running = [], led = new Map(of.map((r) => [r.hex, 0]));
  let k = 0;
  const orderBook = { cutoffOf: (x) => (x + 1) * B, lead: (rid) => { const hex = toHex(rid); led.set(hex, led.get(hex) + 1); return new Promise((r) => running.push([k + 4, r])); } };
  const turns = orderLeadTurns({ orderBook, db: book(holding, cancels), now: () => (k + 1) * B + 100, log: () => {} });
  for (k = 10; k < 10 + 60 * 7; k++) {
    for (const x of running.filter((y) => y[0] <= k)) { running.splice(running.indexOf(x), 1); x[1]({ ok: true, empty: false, orderIds: [], timings: {} }); }
    await settle();
    turns.start(of.filter((_, i) => i % 7 === k % 7), k);
  }
  return led;
}
const many = Array.from({ length: 180 }, (_, i) => { const hex = (i + 1).toString(16).padStart(64, '0'); return { rid: new Uint8Array(Buffer.from(hex, 'hex')), hex, pending: false }; });

test('more than twice the places: every round with orders gets its turn, the one that waited longest first', async () => {
  const led = await ledIn({ of: many, holding: many });
  const c = [...led.values()];
  assert.equal(c.filter((n) => !n).length, 0, 'rounds never led');
  assert.ok(Math.max(...c) <= 3 * Math.min(...c), `led ${Math.min(...c)} to ${Math.max(...c)} times`);
});

test('a cancel of an order this seat does not hold does not put its round beside those with orders', async () => {
  const honest = many.at(-1);
  const led = await ledIn({ of: many, holding: [honest], cancels: many.slice(0, -1) });
  assert.equal(led.get(honest.hex), 60, 'led at every one of its turns');
});

test('a clock set back starves no round passed over before', async () => {
  // 40 rounds with orders in each turn of this seat, 16 places, every lead over by the seat's next turn
  const few = many.slice(0, 40), led = new Map(few.map((r) => [r.hex, 0]));
  let k = 7010, open = [];
  const orderBook = { cutoffOf: (x) => (x + 1) * B, lead: (rid) => { const hex = toHex(rid); led.set(hex, led.get(hex) + 1); return new Promise((r) => open.push(r)); } };
  const turns = orderLeadTurns({ orderBook, db: book(few), now: () => (k + 1) * B + 100, log: () => {} });
  const turn = async (at) => { k = at; turns.start(few, k); for (const r of open.splice(0)) r({ ok: true, empty: false, orderIds: [], timings: {} }); await settle(); };
  await turn(7010);
  for (let t = 0; t < 20; t++) await turn(10 + t * 7);
  assert.equal([...led.values()].filter((n) => !n).length, 0, 'rounds never led');
});

test('an undecided batch puts its round among those with orders until it has lapsed after the close', () => {
  assert.equal(batchWaits(true, 100000, 100000 + PENDING_AFTER_CLOSE_MS), true);
  assert.equal(batchWaits(true, 100000, 100001 + PENDING_AFTER_CLOSE_MS), false);
  assert.equal(batchWaits(true, 0, 9e15), true, 'a round whose close is not known');
  assert.equal(batchWaits(false, 100000, 1), false);
});
