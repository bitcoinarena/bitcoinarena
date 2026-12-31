// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /round-publication?round= (kanban #7936): a node hands out the proof that a held round (or its series) was published in a
// block, so that a reader with headers only can check it lies below the beacon block (servedPublicationHolds) - also for a round
// nobody has been served yet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { presenceBook } from '../src/presence-book.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { seriesTemplate, seriesRound, seriesIndexAt, seriesId, seriesPublicationOutput } from '../../arena-protocol/src/series.js';
import { decodeRoundContract, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { servedPublicationHolds } from '../../arena-protocol/src/client-committee.js';
import { beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { chainOf, publicationOf } from '../../arena-protocol/tools/chainview.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const NOW = 1790600000000;
const HEIGHT = 900000, FIRST = HEIGHT - 20, BLOCKS = 30, BEACON_AFTER = 15, SPACING = 600;

const template = seriesTemplate({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 0n, entryCloseMs: 0n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144,
  publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: HEIGHT, censusRoot: b32(2), stakeMsat: 0n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
  rankNumerator: 3, rankDenominator: 4, nodes: [b32(7), b32(8)] }, seriesIndexAt(NETWORK_ID_REGTEST, NOW) - 1);

const decoded = (c) => decodeRoundContract(encodeRoundContract(c));
const seriesContract = decoded(seriesRound(template, 1));
// a round of no series, in the same time frame
const singleContract = decoded({ ...seriesContract, seriesId: undefined, roundIndex: undefined, censusRoot: b32(3) });
const committeeMs = Number(seriesContract.committeeTimeMs);

/** A chain of BLOCKS blocks, `tx` in the block at index `at` (none without one): block BEACON_AFTER is at the committee time. */
function viewWith(tx, at) {
  const blocks = Array.from({ length: BLOCKS }, (_, i) => ({ transactions: tx && i === at ? [tx] : [] }));
  return chainOf(blocks, FIRST, { timeOf: (i) => Math.floor(committeeMs / 1000) + (i - BEACON_AFTER) * SPACING });
}
const headersOf = (view) => view.blocks.map((b) => b.header);
const beaconIndex = (contract) => {
  const named = beaconFromChain(contract, { headers: headersOf(viewWith()), firstHeight: FIRST });
  assert.equal(named.ok, true, named.why);
  return named.height - FIRST;
};
const seriesPublication = (sid) => serializeSpend({
  inputs: [{ txid: sid, vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(sid)], witnesses: [[new Uint8Array(64)]],
});

async function node(t, views) {
  const empty = viewWith();   // one view: a node's blocks are one object each, kept between asks
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => committeeMs + 1000,
    chainFor: ({ roundIdBytes } = {}) => (roundIdBytes && views.get(toHex(roundIdBytes))) || empty });
  t.after(() => s.close());
  const get = async (query) => {
    // as a reader does: a node still reading its chain is asked again
    let r = await fetch(`http://127.0.0.1:${s.port}/round-publication${query}`);
    for (let again = 0; r.status === 503 && again < 5; again++) { await r.text(); r = await fetch(`http://127.0.0.1:${s.port}/round-publication${query}`); }
    const body = await r.text();
    return { status: r.status, cors: r.headers.get('access-control-allow-origin'), body: r.status === 200 ? JSON.parse(body) : body.trim() };
  };
  return { s, get };
}

const holds = (contract, rid, publication) => servedPublicationHolds({ contract, roundId: rid, publication, headers: headersOf(viewWith()), firstHeight: FIRST });
/** The reader's check against the headers of the very chain the node holds. */
const holdsIn = (view, contract, rid, publication) => servedPublicationHolds({ contract, roundId: rid, publication, headers: headersOf(view), firstHeight: view.firstHeight });

for (const [name, contract, txOf] of [
  ['a series round', seriesContract, () => seriesPublication(seriesContract.seriesId)],
  ['a round of no series', singleContract, () => publicationOf(singleContract)],
]) {
  test(`${name}: the answer passes the reader's check`, async (t) => {
    const views = new Map();
    const { s, get } = await node(t, views);
    const rid = s.round.open(contract);
    const view = viewWith(txOf(), 1);
    views.set(toHex(rid), view);
    const got = await get(`?round=${toHex(rid)}`);
    assert.equal(got.status, 200, got.body);
    assert.equal(got.cors, '*');
    assert.equal(got.body.round, toHex(rid));
    assert.equal(got.body.sig, undefined, 'no creator signature is kept');
    const checked = holdsIn(view, contract, rid, got.body.publication);
    assert.equal(checked.ok, true, checked.why);
    assert.equal(checked.height, FIRST + 1);
    assert.equal(holds(contract, rid, got.body.publication).ok, false, 'headers without it prove nothing');
    // either letter case names the same round
    assert.equal((await get(`?round=${toHex(rid).toUpperCase()}`)).status, 200);
  });

  test(`${name} published in the beacon block: the answer is there, the reader refuses it`, async (t) => {
    const views = new Map();
    const { s, get } = await node(t, views);
    const rid = s.round.open(contract);
    const view = viewWith(txOf(), beaconIndex(contract));
    views.set(toHex(rid), view);
    const got = await get(`?round=${toHex(rid)}`);
    assert.equal(got.status, 200, got.body);
    const checked = holdsIn(view, contract, rid, got.body.publication);
    assert.equal(checked.ok, false);
    assert.match(checked.why, /not below its beacon block/);
  });
}

test('a creator signature kept for that publication is handed with it', async (t) => {
  const views = new Map();
  const { s, get } = await node(t, views);
  const rid = s.round.open(seriesContract);
  const tx = seriesPublication(seriesContract.seriesId);
  views.set(toHex(rid), viewWith(tx, 1));
  const sig = new Uint8Array(64).fill(9);
  s.round.putSeriesPublicationSig(seriesContract.seriesId, toHex(parseTransaction(tx).txid), sig);
  const got = await get(`?round=${toHex(rid)}`);
  assert.equal(got.status, 200, got.body);
  assert.equal(got.body.sig, toHex(sig));
});

test('a stranger posted an unsigned copy before: from protocol 40 on the one its creator signed is handed out, below it the first', async (t) => {
  const views = new Map();
  const { s, get } = await node(t, views);
  const v40 = Number(seriesContract.protocolVersion) >= 40;
  const rid = s.round.open(seriesContract), sid = seriesContract.seriesId, own = seriesPublication(sid);
  const copy = serializeSpend({ inputs: [{ txid: b32(5), vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(sid)], witnesses: [[new Uint8Array(64)]] });
  const view = chainOf(Array.from({ length: BLOCKS }, (_, i) => ({ transactions: i === 1 ? [copy] : i === 2 ? [own] : [] })), FIRST,
    { timeOf: (i) => Math.floor(committeeMs / 1000) + (i - BEACON_AFTER) * SPACING });
  views.set(toHex(rid), view);
  assert.equal((await get(`?round=${toHex(rid)}`)).body.publication.transaction, toHex(copy), 'no signature known: the first');
  s.round.putSeriesPublicationSig(sid, toHex(parseTransaction(own).txid), new Uint8Array(64).fill(9));
  s.round.seriesPublicationRule = v40 ? s.round.seriesPublicationRule : () => (txid) => !!s.round.seriesPublicationSigOf(sid, txid);
  const got = await get(`?round=${toHex(rid)}`);
  assert.equal(got.body.publication.transaction, toHex(own));
  assert.equal(got.body.sig, toHex(new Uint8Array(64).fill(9)));
  assert.equal(holdsIn(view, seriesContract, rid, got.body.publication).ok, true);
});

test('an unknown round, a held round not in a block yet, and another form', async (t) => {
  const { s, get } = await node(t, new Map());
  const unknown = await get(`?round=${'ab'.repeat(32)}`);
  assert.equal(unknown.status, 404);
  assert.match(unknown.body, /does not hold/);
  const rid = s.round.open(singleContract);
  const early = await get(`?round=${toHex(rid)}`);
  assert.equal(early.status, 404);
  assert.match(early.body, /no confirmed publication/);
  for (const bad of ['', '?round=', '?round=ab', `?round=${'ab'.repeat(32)}zz`, `?round=${'zz'.repeat(32)}`]) assert.equal((await get(bad)).status, 400, bad);
});

/** The view of `n` fresh blocks (nothing kept for them yet), `tx` at index `at`; every read of a block's transactions is counted, and
 * `spend` is what one read costs. */
function freshView(n, tx = null, at = -1, spend = () => {}) {
  const reads = { n: 0 };
  const view = chainOf(Array.from({ length: n }, (_, i) => ({ transactions: tx && i === at ? [tx] : [] })), FIRST,
    { timeOf: (i) => Math.floor(committeeMs / 1000) + (i - BEACON_AFTER) * SPACING });
  for (const block of view.blocks) {
    const held = block.transactions;
    Object.defineProperty(block, 'transactions', { get: () => { reads.n++; spend(); return held; } });
  }
  return { view, reads };
}
/** A block that takes at least 2 ms to read, so that one slice of the door never reads a long view through. */
const slow = () => { for (const until = performance.now() + 2; performance.now() < until;); };
const rawGet = (s, rid) => fetch(`http://127.0.0.1:${s.port}/round-publication?round=${toHex(rid)}`);

test('a view not read through yet: 503 with retry-after when the 15 ms of one ask are up, never an answer from half a view', async (t) => {
  const views = new Map();
  const { s } = await node(t, views);
  const rid = s.round.open(singleContract);
  const { view, reads } = freshView(100, publicationOf(singleContract), 99, slow);
  views.set(toHex(rid), view);
  const r = await rawGet(s, rid);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('retry-after'), '2');
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(await r.text(), /still reading its chain/);
  assert.ok(reads.n >= 1 && reads.n < 100, `read ${reads.n}`);
  const got = await answered(s, rid);
  assert.equal(got.status, 200);
  assert.equal((await got.json()).publication.transaction, toHex(publicationOf(singleContract)));
});

test('a block whose kept payloads lack the round is not read again', async (t) => {
  const views = new Map();
  const { s, get } = await node(t, views);
  const rid = s.round.open(singleContract);
  const { view, reads } = freshView(20);
  views.set(toHex(rid), view);
  assert.equal((await get(`?round=${toHex(rid)}`)).status, 404);
  reads.n = 0;
  assert.equal((await get(`?round=${toHex(rid)}`)).status, 404);
  assert.equal(reads.n, 0);
});

test('60 asks a minute from one asker, then 429', async (t) => {
  const { s } = await node(t, new Map());
  const rid = s.round.open(singleContract);
  for (let i = 0; i < 60; i++) assert.notEqual((await rawGet(s, rid)).status, 429, `ask ${i + 1}`);
  assert.equal((await rawGet(s, rid)).status, 429);
});

test('where the creator\'s signature counts and none is known for what is handed out, the answer says unsigned', async (t) => {
  const views = new Map();
  const { s, get } = await node(t, views);
  const rid = s.round.open(seriesContract), sid = seriesContract.seriesId, tx = seriesPublication(sid);
  views.set(toHex(rid), viewWith(tx, 1));
  // where it does not count, nothing is said
  s.round.seriesPublicationRule = () => null;
  assert.equal('unsigned' in (await get(`?round=${toHex(rid)}`)).body, false);
  s.round.seriesPublicationRule = () => (txid) => !!s.round.seriesPublicationSigOf(sid, txid);
  const without = await get(`?round=${toHex(rid)}`);
  assert.equal(without.status, 200, without.body);
  assert.equal(without.body.unsigned, true);
  assert.equal(without.body.sig, undefined);
  s.round.putSeriesPublicationSig(sid, toHex(parseTransaction(tx).txid), new Uint8Array(64).fill(9));
  const signed = await get(`?round=${toHex(rid)}`);
  assert.equal(signed.body.sig, toHex(new Uint8Array(64).fill(9)));
  assert.equal('unsigned' in signed.body, false);
});

test('a round asked about before it was held is answered once it is held', async (t) => {
  const { s } = await node(t, new Map());
  const view = viewWith(publicationOf(singleContract), 1);
  const roster = { chainFor: () => view, censusFor: () => null, committeeFor: () => null };
  const book = presenceBook({ round: s.round, roster, verify: () => true });
  const probe = openStore(':memory:'), other = await serve(probe, { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => committeeMs + 1000 });
  t.after(() => other.close());
  const ridHex = toHex(other.round.open(singleContract));
  book.dutyOf(ridHex);
  assert.equal(book.publicationProofOf(ridHex), null, 'not held');
  s.round.open(singleContract);
  assert.notEqual(book.publicationProofOf(ridHex), null);
});

for (const [name, chainFor] of [['no view', () => undefined], ['a view still pending', () => ({ pending: true, firstHeight: FIRST, blocks: [] })]]) {
  test(`${name}: 503, not "no confirmed publication"`, async (t) => {
    const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => committeeMs + 1000, chainFor });
    t.after(() => s.close());
    const r = await rawGet(s, s.round.open(singleContract));
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '2');
    assert.match(await r.text(), /still reading its chain/);
  });
}

const stranger = (sid, n) => serializeSpend({ inputs: [{ txid: b32(n), vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(sid)], witnesses: [[new Uint8Array(64)]] });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** Asks until the door is through its reading (the node reads on by itself between two asks). */
async function answered(s, rid) {
  for (let ask = 0; ask < 50; ask++) {
    const r = await rawGet(s, rid);
    if (r.status !== 503) return r;
    await r.text(); await pause(20);
  }
  return assert.fail('still reading after 50 asks');
}

test('copies in full blocks: a later ask reads no block again and asks the store once for each transaction that carries the payload', async (t) => {
  const views = new Map();
  const { s } = await node(t, views);
  const rid = s.round.open(seriesContract), sid = seriesContract.seriesId, own = seriesPublication(sid);
  const filler = (i) => Array.from({ length: 5 }, (_, k) => stranger(b32(77), 20 + i * 5 + k));
  const view = chainOf(Array.from({ length: BLOCKS }, (_, i) => ({ transactions: i < 10 ? [...filler(i), stranger(sid, 100 + i)] : i === 10 ? [own] : [] })), FIRST,
    { timeOf: (i) => Math.floor(committeeMs / 1000) + (i - BEACON_AFTER) * SPACING });
  const reads = { n: 0 };
  for (const block of view.blocks) { const held = block.transactions; Object.defineProperty(block, 'transactions', { get: () => { reads.n++; return held; } }); }
  views.set(toHex(rid), view);
  s.round.putSeriesPublicationSig(sid, toHex(parseTransaction(own).txid), new Uint8Array(64).fill(9));
  let asks = 0;
  const sigOf = s.round.seriesPublicationSigOf.bind(s.round);
  s.round.seriesPublicationSigOf = (...a) => { asks++; return sigOf(...a); };
  s.round.seriesPublicationRule = () => (txid) => !!s.round.seriesPublicationSigOf(sid, txid);
  assert.equal((await (await answered(s, rid)).json()).publication.transaction, toHex(own));
  reads.n = 0; asks = 0;
  const again = await rawGet(s, rid);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).publication.transaction, toHex(own));
  assert.equal(asks, 12, 'the 11 carriers once each, and the signature handed out');
  assert.equal(reads.n, 2, 'only the two transactions handed or kept as the first are read');
});

// THE READER AND ITS LIST (kanban #7936), with a clock of the test's own: a read costs what the test says, a timer runs when stepped
function ownClock() {
  let now = 0; const due = [], pauses = [];
  return {
    pauses, now: () => now, spend: (ms) => { now += ms; },
    later: (fn, ms) => { due.push(fn); pauses.push(ms); },
    step() { const fn = due.shift(); if (fn) fn(); return !!fn; },
    /** Runs the reader until it rests; -> the slices it took. */
    drain() { let n = 0; while (this.step()) assert.ok(++n < 10000, 'the reader never rests'); return n; },
  };
}
/** A proof book over a node's held rounds, its chain views and its clock the test's own. */
async function ownBook(t) {
  const { s } = await node(t, new Map());
  const views = new Map(), clock = ownClock(), lines = [];
  const roster = { chainFor: ({ roundIdBytes }) => views.get(toHex(roundIdBytes)) || null, censusFor: () => null, committeeFor: () => null };
  const book = presenceBook({ round: s.round, roster, verify: () => true, log: (l) => lines.push(l), proofClock: clock });
  let opened = 0;
  /** A held round of its own with a fresh view of `n` blocks, its publication in the last one; every read costs `cost` ms. */
  const round = (n, cost = 1) => {
    const contract = opened++ ? decoded({ ...singleContract, censusRoot: b32(100 + opened) }) : singleContract;
    const rid = toHex(s.round.open(contract)), tx = publicationOf(contract);
    const fresh = freshView(n, tx, n - 1, () => clock.spend(cost));
    views.set(rid, fresh.view);
    return { rid, contract, tx: toHex(tx), ...fresh };
  };
  let down = false;
  const ask = (r) => book.publicationProofOf(r.rid, null, { newBlocks: true, stopped: () => down });
  return { views, clock, lines, round, ask, shutDown: (yes) => { down = yes; } };
}

test('50 asks while the reader runs parse no block', async (t) => {
  const { clock, round, ask } = await ownBook(t);
  const r = round(100);
  assert.deepEqual(ask(r), { reading: true });
  assert.equal(r.reads.n, 15, '15 ms of blocks of 1 ms');
  const other = round(100);
  for (let i = 0; i < 50; i++) assert.deepEqual(ask(i % 2 ? r : other), { reading: true });
  assert.equal(r.reads.n, 15);
  assert.equal(other.reads.n, 0);
  clock.drain();
  assert.equal(ask(r).transaction, r.tx);
  assert.equal(ask(other).transaction, other.tx);
});

test('3,000 nearly empty blocks need few slices, and each pause is as long as its slice, at least 5 ms', async (t) => {
  const { clock, round, ask } = await ownBook(t);
  const r = round(3000, 1 / 64);
  assert.deepEqual(ask(r), { reading: true });
  assert.equal(r.reads.n, 960, '15 ms of blocks');
  assert.equal(clock.drain(), 3);
  assert.deepEqual(clock.pauses, [15, 15, 15]);
  assert.equal(ask(r).transaction, r.tx);

  const slowBlocks = round(3, 40);
  clock.pauses.length = 0;
  assert.deepEqual(ask(slowBlocks), { reading: true });
  assert.equal(slowBlocks.reads.n, 1, 'one block may overrun');
  clock.step();
  assert.equal(slowBlocks.reads.n, 2);
  assert.deepEqual(clock.pauses, [40, 40]);
  clock.drain();

  const quick = round(20);
  clock.pauses.length = 0;
  assert.deepEqual(ask(quick), { reading: true });
  clock.step();
  assert.equal(quick.reads.n, 20 + 2, 'the last block: its commitments, its index, its carriers');
  assert.deepEqual(clock.pauses, [15], 'read through: no further slice');
  const short = round(1000, 1 / 64), behind = round(1000, 1 / 64);
  clock.pauses.length = 0;
  ask(short); ask(behind);
  assert.equal(short.reads.n, 960);
  clock.step(); clock.step();
  assert.equal(clock.pauses[1], 5, 'a slice of under 5 ms still pauses 5 ms');
  clock.drain();
});

test('a second round asked while the first is read is served without a further ask, one slice each in turn', async (t) => {
  const { clock, round, ask } = await ownBook(t);
  const first = round(100), second = round(40);
  assert.deepEqual(ask(first), { reading: true });
  assert.deepEqual(ask(second), { reading: true });
  clock.step();
  assert.deepEqual([first.reads.n, second.reads.n], [30, 0]);
  clock.step();
  assert.deepEqual([first.reads.n, second.reads.n], [30, 15]);
  clock.step();
  assert.deepEqual([first.reads.n, second.reads.n], [45, 15]);
  clock.drain();
  assert.deepEqual([first.reads.n, second.reads.n], [102, 42]);
  assert.equal(ask(second).transaction, second.tx);
});

test('40 rounds asked: 32 wait, all others are told to ask again', async (t) => {
  const { clock, round, ask } = await ownBook(t);
  const rounds = Array.from({ length: 40 }, () => round(20));
  for (const r of rounds) assert.deepEqual(ask(r), { reading: true });
  // asked twice: a round takes one place
  for (const r of rounds) assert.deepEqual(ask(r), { reading: true });
  clock.drain();
  assert.deepEqual(rounds.map((r) => r.reads.n), [...Array(32).fill(22), ...Array(8).fill(0)]);
  // the reader rests: a round without a place gets one with its next ask
  assert.deepEqual(ask(rounds[39]), { reading: true });
  clock.drain();
  assert.equal(ask(rounds[39]).transaction, rounds[39].tx);
});

test('a view replaced in the middle: the reader goes over to the new one by itself', async (t) => {
  const { views, clock, round, ask } = await ownBook(t);
  const r = round(2000);
  ask(r);
  clock.step();
  const next = freshView(40, publicationOf(r.contract), 39, () => clock.spend(1));
  views.set(r.rid, next.view);
  const left = r.reads.n;
  // an ask right after, before the reader has seen it, parses nothing
  assert.deepEqual(ask(r), { reading: true });
  assert.equal(next.reads.n, 0);
  clock.drain();
  assert.equal(r.reads.n, left);
  assert.equal(next.reads.n, 42);
  assert.equal(ask(r).transaction, r.tx);
});

test('a round whose view is gone is taken out of the list', async (t) => {
  const { views, clock, round, ask } = await ownBook(t);
  const gone = round(100), held = round(40);
  ask(gone); ask(held);
  views.delete(gone.rid);
  clock.drain();
  assert.equal(gone.reads.n, 15);
  assert.equal(held.reads.n, 42);
});

test('an error in one round takes only that round out, and is logged once', async (t) => {
  const { clock, lines, round, ask } = await ownBook(t);
  const bad = round(100), good = round(40);
  Object.defineProperty(bad.view.blocks[50], 'transactions', { get: () => { throw new Error('this block cannot be read'); } });
  ask(bad); ask(good);
  clock.drain();
  assert.equal(good.reads.n, 42);
  assert.equal(bad.reads.n, 50);
  const said = lines.filter((l) => /this block cannot be read/.test(l));
  assert.equal(said.length, 1, lines.join('\n'));
  assert.ok(said[0].includes(bad.rid.slice(0, 16)), said[0]);
});

test('at shutdown the list is emptied and the reader stops', async (t) => {
  const { clock, round, ask, shutDown } = await ownBook(t);
  const a = round(100), b = round(100);
  ask(a); ask(b);
  shutDown(true);
  assert.equal(clock.drain(), 1);
  assert.deepEqual([a.reads.n, b.reads.n], [15, 0]);
  // nothing waits any more: an ask reads its own share again
  shutDown(false);
  const c = round(100);
  ask(c);
  assert.equal(c.reads.n, 15);
  clock.drain();
  assert.deepEqual([a.reads.n, b.reads.n], [15, 0]);
});

test('a node shut down in the middle of the reading reads nothing after', async () => {
  const { view, reads } = freshView(200, null, -1, slow);
  const s = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, roundClock: () => committeeMs + 1000, chainFor: () => view });
  const r = await rawGet(s, s.round.open(singleContract));
  assert.equal(r.status, 503);
  const first = reads.n;
  await r.text();
  while (reads.n <= first) await pause(1);
  await s.close();
  const read = reads.n;
  await pause(200);
  assert.ok(read < 200, `read on before the shutdown: ${read}`);
  assert.equal(reads.n, read);
});
