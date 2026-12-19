// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5935, ruling 17204: an entry names at most 2 x DONATION_SET_MAX_RECIPIENTS donation outpoints and a free entry names none, in the codec,
// so entryMaxBytes() bounds every entry on every path. Before it a free entry's list was bounded only by the door's read cap (6,543 outpoints,
// 262,122 bytes against an entryMaxBytes() of 165,592), and a seat's copy from a peer checked no count at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { lockSetEntryCheck } from '../src/lock-set-entry-check.js';
import { LOCK_NAMER_CLAIMS, lockNamerAnswer, lockNamerMaxBytes } from '../src/lock-namer-answer.js';
import { HOSTED } from './plugins/hosted.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH, NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import * as contracts from '../../arena-protocol/src/contracts.js';
import { DONATION_SET_MAX_RECIPIENTS, donationSetId } from '../../arena-protocol/src/donation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { TAG } from '../../arena-protocol/src/constants.js';
import { taggedHash, toHex, fromHex } from '../../arena-protocol/src/hash.js';

const { encodeRoundContract, roundId, encodeEntryContract, decodeEntryContract, ENTRY_ITEMS_MAX } = contracts;
const MAX = 2 * DONATION_SET_MAX_RECIPIENTS;
const b32 = (n) => new Uint8Array(32).fill(n);
const roundOf = (stakeMsat) => ({
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID,
  simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n, entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20,
  slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat, bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40,
  spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)],
});
const FREE = roundOf(0n), PAID = roundOf(100000n);
const none = { txid: new Uint8Array(32), outIdx: 0n };
const outpoints = (n) => Array.from({ length: n }, (_, i) => ({ txid: b32(i % 251), outIdx: BigInt(i) }));
const entryOf = (round, more = {}) => ({
  roundId: roundId(round), playerPubkey: b32(5), sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: b32(7),
  stakeMsat: round.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32),
  stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: new Uint8Array(32), ...more,
});
const idOf = (bytes) => taggedHash(TAG.entryContract, bytes);

// THE BYTES THE ENCODER NO LONGER WRITES, as a client outside the rule would send them. The stake is the u64 after the type, the version and four
// 32-byte fields; a bare entry's donation list is its tail, a u16 count and 40 bytes an outpoint.
const STAKE_AT = 1 + 2 + 4 * 32, OUTPOINT = 40;
const bare = encodeEntryContract(entryOf(PAID)).length;
const widened = (entry, n) => {
  const paid = encodeEntryContract({ ...entry, stakeMsat: entry.stakeMsat || 1n, donationOutpoints: outpoints(Math.min(n, MAX)) });
  const bytes = new Uint8Array(paid.length + Math.max(0, n - MAX) * OUTPOINT);
  bytes.set(paid.subarray(0, bare + 2 + Math.min(n, MAX) * OUTPOINT));
  bytes.set(paid.subarray(bare + 2 + Math.min(n, MAX) * OUTPOINT), bare + 2 + n * OUTPOINT);
  bytes[bare] = n >> 8; bytes[bare + 1] = n & 255;
  if (!entry.stakeMsat) bytes.fill(0, STAKE_AT, STAKE_AT + 8);
  return bytes;
};
const freeWithOne = widened(entryOf(FREE), 1);
const order = { pick: 0, limitPrice: 50 };   // only a book's order is brought from a peer by round.importEntry (kanban #2070)
const paidAtBound = encodeEntryContract(entryOf(PAID, { ...order, donationOutpoints: outpoints(MAX) }));
const paidPastBound = widened(entryOf(PAID, order), MAX + 1);
const NO_FREE = /a free entry names no donation outpoint, this one 1/, NO_MORE = new RegExp(`an entry names at most ${MAX} donation outpoints, this one ${MAX + 1}`);

const seatHolding = async (...rounds) => {
  const store = openStore();
  for (const r of rounds) store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(r), encodeRoundContract(r));
  const seat = await serve(store, { plugins: HOSTED, port: 0, funded: () => true });
  return { seat, url: `http://127.0.0.1:${seat.port}` };
};
const peerServing = async (entries) => {
  const peer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://peer'), bytes = url.pathname === '/entry' ? entries.get(url.searchParams.get('id')) : null;
    if (!bytes) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(Buffer.from(bytes));
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${peer.address().port}`, close: () => { peer.closeAllConnections(); peer.close(); } };
};

test('the bytes under test differ from an entry only in what the rule names', () => {
  assert.equal(contracts.ENTRY_DONATION_OUTPOINTS_MAX, MAX, 'the bound is derived from the set\'s');
  assert.equal(paidPastBound.length, paidAtBound.length + OUTPOINT);
  assert.equal(decodeEntryContract(paidAtBound).donationOutpoints.length, MAX);
  const seven = entryOf(PAID, order);
  assert.deepEqual(widened(seven, 7), encodeEntryContract({ ...seven, donationOutpoints: outpoints(7) }), 'below the bound they are the encoder\'s own bytes');
});

test('entryMaxBytes() is at least the widest entry of every kind, and one outpoint more is no entry of any', () => {
  const tails = {
    federationId: b32(1), operatorId: b32(1), frontendPk: fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
    items: Array.from({ length: ENTRY_ITEMS_MAX }, (_, i) => ({ itemId: String.fromCharCode(97 + i).padEnd(32, 'z'), purchaseId: b32(1), ownerSig: new Uint8Array(64) })),
    attempt: 0, copiedRunRule: b32(1), identityPubkey: b32(1), identitySig: new Uint8Array(64), bot: true,
  };
  // the report's table (w5935.md): what bounds the outpoints of each kind, and the tail each may carry
  const kinds = [
    ['free', entryOf(FREE, { ...tails, commit: b32(1) }), 0],
    ['paid, protocol 27 and later (gifts in the fee lock)', entryOf(PAID, { ...tails, commit: b32(1) }), 0],
    ['paid, protocol 11 to 26 (reserves)', entryOf(PAID, { ...tails, commit: b32(1), reserveOutpoint: none }), MAX],
    ['paid, older', entryOf(PAID, { ...tails, commit: b32(1) }), MAX],
    ['a market order', entryOf(PAID, { ...tails, ...order, orderExpiryMs: 1n }), MAX],
  ];
  for (const [kind, entry, most] of kinds) {
    const widest = encodeEntryContract({ ...entry, ...(most ? { donationOutpoints: outpoints(most) } : {}) });
    assert.ok(widest.length <= entryMaxBytes(), `${kind}: ${widest.length} bytes of ${entryMaxBytes()}`);
    assert.deepEqual(encodeEntryContract(decodeEntryContract(widest)), widest, `${kind}: the widest entry reads back`);
  }
  assert.equal(encodeEntryContract({ ...kinds[2][1], donationOutpoints: outpoints(MAX) }).length, entryMaxBytes(), 'the widest kind is the maximum itself');
  assert.throws(() => encodeEntryContract(entryOf(FREE, { donationOutpoints: outpoints(1) })), NO_FREE);
  assert.throws(() => decodeEntryContract(freeWithOne), NO_FREE);
  for (const [kind, entry] of kinds.slice(1)) {
    assert.throws(() => encodeEntryContract({ ...entry, donationOutpoints: outpoints(MAX + 1) }), NO_MORE, kind);
    assert.throws(() => decodeEntryContract(widened(entry, MAX + 1)), NO_MORE, kind);
  }
});

test('the door refuses a free entry with one donation outpoint and a paid one with 4,097, and reads one with 4,096 as an entry', async () => {
  const { seat, url } = await seatHolding(FREE, PAID);
  try {
    const post = async (bytes) => { const r = await fetch(`${url}/entry`, { method: 'POST', body: bytes }); return { status: r.status, said: await r.text() }; };
    const free = await post(freeWithOne);
    assert.match(free.said, NO_FREE);
    assert.ok(free.status >= 400 && !seat.round.entry(idOf(freeWithOne)), `the door answered ${free.status}`);
    const past = await post(paidPastBound);
    assert.match(past.said, NO_MORE);
    assert.ok(past.status >= 400 && !seat.round.entry(idOf(paidPastBound)), `the door answered ${past.status}`);
    // a seat with no federation port takes no paid entry at its door: the refusal is that one, and no word about its outpoints
    const at = await post(paidAtBound);
    assert.doesNotMatch(at.said, /donation outpoint/);
    assert.equal((await post(encodeEntryContract(entryOf(FREE)))).status, 201, 'a free entry naming none is taken');
  } finally { await seat.close(); }
});

test('round.importEntry, from a peer over HTTP, refuses both and keeps the paid entry with 4,096', async () => {
  const { seat } = await seatHolding(FREE, PAID);
  const freeOrder = widened(entryOf(FREE, order), 1);
  const peer = await peerServing(new Map([freeOrder, paidPastBound, paidAtBound].map((b) => [toHex(idOf(b)), b])));
  try {
    const replayed = async (bytes) => { try { return await seat.orderBook.replayOrder(toHex(idOf(bytes)), peer.url, toHex(roundId(PAID))); } catch (e) { return { ok: false, why: e.message }; } };
    assert.match((await replayed(freeOrder)).why, NO_FREE);
    assert.match((await replayed(paidPastBound)).why, NO_MORE);
    await replayed(paidAtBound);
    assert.deepEqual(seat.round.entry(idOf(paidAtBound)), paidAtBound, 'the entry at the bound is kept');
    for (const b of [freeOrder, paidPastBound]) {
      assert.throws(() => seat.round.importEntry(b, toHex(idOf(b))), /donation outpoint/);
      assert.equal(seat.round.entry(idOf(b)), null);
    }
  } finally { peer.close(); await seat.close(); }
});

test('a peer\'s copy read over HTTP for the lock set reaches the paid entry with 4,096 and neither of the others', async () => {
  const peer = await peerServing(new Map([freeWithOne, paidPastBound, paidAtBound].map((b) => [toHex(idOf(b)), b])));
  let reached = null;
  const check = lockSetEntryCheck({ round: { entry: () => null }, peersOf: () => [peer.url], portOf: async () => null,
    decode: (b) => { const e = decodeEntryContract(b); reached = (e.donationOutpoints || []).length; return e; } });
  try {
    for (const [bytes, round, outpointsRead] of [[freeWithOne, FREE, null], [paidPastBound, PAID, null], [paidAtBound, PAID, MAX]]) {
      reached = null;
      await check(roundId(round), round, toHex(idOf(bytes)));
      assert.equal(reached, outpointsRead);
    }
  } finally { peer.close(); }
});

test('GET /lock-namer keeps its answer inside the envelope for a full roster of the widest entries, and no wider entry gets in', async () => {
  const { seat, url } = await seatHolding(FREE, PAID);
  try {
    const lock = { txid: b32(9), outIdx: 0n }, widest = encodeEntryContract(entryOf(PAID, { ...order, stakeLockOutpoint: lock, donationOutpoints: outpoints(MAX) }));
    seat.round.importEntry(widest, toHex(idOf(widest)));
    const said = await fetch(`${url}/lock-namer?kind=stake&outpoint=${toHex(lock.txid)}:0&player=${toHex(b32(5))}`);
    assert.equal(said.status, 200);
    const named = { entryId: idOf(widest), bytes: widest, sig: new Uint8Array(64) };
    assert.equal(JSON.parse(await said.text()).bytes, toHex(widest));
    const full = JSON.stringify(lockNamerAnswer(named, Array(LOCK_NAMER_CLAIMS).fill(named), true)).length;
    assert.ok(full <= lockNamerMaxBytes(), `a full roster answers ${full} bytes of ${lockNamerMaxBytes()}`);
    // what made an answer outgrow it: a free entry with 6,000 outpoints, 240,402 bytes, taken at the door
    const wide = widened(entryOf(FREE, { stakeLockOutpoint: { txid: b32(8), outIdx: 0n } }), 6000);
    assert.ok(wide.length > entryMaxBytes());
    const posted = await fetch(`${url}/entry`, { method: 'POST', body: wide });
    assert.ok(posted.status >= 400, `the door answered ${posted.status}`);
    assert.equal((await fetch(`${url}/lock-namer?kind=stake&outpoint=${toHex(b32(8))}:0&player=${toHex(b32(5))}`)).status, 404);
  } finally { await seat.close(); }
});

test('a store that holds entries past the bound starts; the seat keeps the rows and neither serves nor counts them', async () => {
  const store = openStore();
  for (const r of [FREE, PAID]) store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(r), encodeRoundContract(r));
  const honest = encodeEntryContract(entryOf(FREE, { playerPubkey: b32(6) }));
  const lock = { txid: b32(9), outIdx: 0n };
  const kept = [widened(entryOf(FREE, { stakeLockOutpoint: lock }), 1), widened(entryOf(PAID, { stakeLockOutpoint: lock }), MAX + 1)];
  const put = (bytes, rid) => store.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 1)').run(idOf(bytes), rid, bytes);
  put(kept[0], roundId(FREE)); put(kept[1], roundId(PAID)); put(honest, roundId(FREE));
  const seat = await serve(store, { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const url = `http://127.0.0.1:${seat.port}`;
    for (const bytes of kept) {
      assert.equal((await fetch(`${url}/entry?id=${toHex(idOf(bytes))}`)).status, 404, 'a row past the bound is not served');
      assert.equal(seat.round.entry(idOf(bytes)), null);
    }
    assert.equal((await fetch(`${url}/lock-namer?kind=stake&outpoint=${toHex(lock.txid)}:0&player=${toHex(b32(5))}`)).status, 404, 'it names no lock');
    assert.deepEqual(new Uint8Array(await (await fetch(`${url}/entry?id=${toHex(idOf(honest))}`)).arrayBuffer()), honest);
    assert.deepEqual(seat.round.entriesOf(roundId(FREE)).map((x) => toHex(x.entryId)), [toHex(idOf(honest))], 'the free round counts its one entry');
    assert.deepEqual(seat.round.entriesOf(roundId(PAID)), []);
    assert.equal(store.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 3, 'no row was deleted');
  } finally { await seat.close(); }
});

test('the owner\'s listing names the rows past the bound in a store file, and writes nothing to it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'entries-5935-')), path = join(dir, 'node.db');
  try {
    const store = openStore(path);
    for (const r of [FREE, PAID]) store.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, 0)').run(roundId(r), encodeRoundContract(r));
    const rows = [[freeWithOne, FREE], [paidPastBound, PAID], [paidAtBound, PAID], [encodeEntryContract(entryOf(FREE)), FREE]];
    for (const [bytes, r] of rows) store.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, 1)').run(idOf(bytes), roundId(r), bytes);
    store.close();
    const before = readFileSync(path);
    const ran = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/entries-past-outpoint-bound.mjs', import.meta.url)), path], { encoding: 'utf8' });
    const lines = ran.stdout.trim().split('\n');
    assert.equal(ran.status, 1, ran.stderr);
    assert.deepEqual(lines.slice(0, -1).map((l) => JSON.parse(l).entry).sort(), [freeWithOne, paidPastBound].map((b) => toHex(idOf(b))).sort());
    assert.equal(lines.at(-1), '2 of 4 stored entries are past the outpoint bound');
    assert.deepEqual(readFileSync(path), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
