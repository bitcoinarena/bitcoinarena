// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4822 (audit wf20 f0-longrun-installer-1): GET /owner/leave is public and unauthenticated, and on every request it read and
// decoded EVERY row of the rounds table (no LIMIT, no window, no cache) and asked signerNodes / entriesOf / stateOf for each. Used rounds
// are never pruned (second-host seat 2: 52k used of 206k), so after weeks a stranger repeating GET /owner/leave held the event loop for
// seconds per request. Safe: one request reads a bounded number of stored rounds; rounds not counted yet keep the seat not free (fail
// closed); rounds free for good are not read again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ownerSecretFromSeed } from '../src/owner.js';
import { encodeRoundContract, decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { serve } from '../src/server.js';
import { openStore, CLOSED } from '../src/store.js';
import { createLeaveRounds } from '../src/leave-rounds.js';

const CONTRACT_HEX = readFileSync(new URL('../../arena-client/test/page-collect-other-seeds.test.js', import.meta.url), 'utf8').match(/CONTRACT_HEX = '([0-9a-f]+)'/)[1];

test('GET /owner/leave (public) reads a bounded number of stored rounds, not every round the seat ever held', async () => {
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(7));
  const ownerRec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const store = { read: () => ownerRec, write: (o) => Object.assign(ownerRec, o), writeCode: () => {} };
  const seat = await serve(openStore(':memory:'), { port: 0, owner: { store } });
  try {
    const base = `http://127.0.0.1:${seat.port}`;
    const db = seat.round.db;
    // weeks of uptime: 20,000 old rounds held, half of them signed by this seat (ended long ago, objection windows over)
    const c = decodeRoundContract(fromHex(CONTRACT_HEX));
    const bytes = Buffer.from(encodeRoundContract({ ...c, nodes: [seat.round.pubkey, ...c.nodes.slice(1)] }));
    const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)');
    const signs = db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)');
    db.exec('BEGIN');
    for (let i = 0; i < 20000; i++) { const id = randomBytes(32); ins.run(id, bytes, CLOSED, 1); if (i % 2) signs.run(id, Buffer.from(seat.round.pubkey)); }
    db.exec('COMMIT');
    let asked = 0;
    for (const f of ['signerNodes', 'entriesOf']) { const orig = seat.round[f].bind(seat.round); seat.round[f] = (rid) => { asked++; return orig(rid); }; }
    const t0 = performance.now();
    const r = await fetch(`${base}/owner/leave`);   // no signature, no owner key: any stranger
    const ms = Math.round(performance.now() - t0);
    assert.equal(r.status, 200);
    const first = await r.json();
    console.log(`GET /owner/leave over 20,000 stored rounds: ${asked} rounds read, ${ms} ms on the seat, uncounted ${first.uncounted}`);
    assert.ok(asked <= 1000, `one stranger GET /owner/leave read ${asked} stored rounds (${ms} ms); the door reads every round the seat ever held`);
    // not counted yet: never "free now" on a partial count
    assert.equal(first.freeNow, false);
    assert.ok(first.uncounted > 0);
    // the rest is counted in passes after it; then free, and the done rounds are not read again
    let st = first;
    for (let i = 0; i < 25 && st.uncounted; i++) { await new Promise((ok) => setTimeout(ok, 1200)); st = await (await fetch(`${base}/owner/leave`)).json(); }
    assert.equal(st.uncounted, undefined, 'all rounds counted in the end');
    assert.equal(st.freeNow, true);
    assert.equal(st.owed, 0);
    await new Promise((ok) => setTimeout(ok, 3100));
    asked = 0;
    const again = await (await fetch(`${base}/owner/leave`)).json();
    assert.equal(again.freeNow, true);
    assert.equal(asked, 0, `rounds free for good were read again: ${asked}`);
  } finally { await seat.close(); }
});

/** A seat's round book over `n` rounds with a committee of three each, this seat in every second one; `prepared` counts the statements over signer_nodes. */
async function bookOf(n) {
  const seat = await serve(openStore(':memory:'), { port: 0 }), db = seat.round.db, c = decodeRoundContract(fromHex(CONTRACT_HEX));
  const bytes = Buffer.from(encodeRoundContract(c)), ids = [];
  const ins = db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, ?, ?)');
  const add = (mine = true) => { const id = new Uint8Array(randomBytes(32)); ins.run(id, bytes, CLOSED, 1); seat.round.recordSignerNodes(id, [...(mine ? [seat.round.pubkey] : []), new Uint8Array(randomBytes(32)), new Uint8Array(randomBytes(32))]); ids.push(id); return id; };
  db.exec('BEGIN'); for (let i = 0; i < n; i++) add(i % 2 === 0); db.exec('COMMIT');
  return { seat, db, c, add, ids };
}
const settled = async (book) => { for (let i = 0; i < 400; i++) { const got = book.rounds(); if (!got.uncounted) return got; await new Promise((ok) => setTimeout(ok, 5)); } throw new Error('never counted'); };

test('kanban #7609: every committee row is read once in the life of a seat, only this seat\'s rounds are read, and one seated later is counted', async () => {
  const { seat, db, c, add } = await bookOf(3000);
  try {
    let pages = 0, whole = 0;
    const prepare = db.prepare.bind(db);
    db.prepare = (sql) => { if (/FROM signer_nodes WHERE rowid </.test(sql)) pages++; if (/DISTINCT round_id FROM signer_nodes/.test(sql)) whole++; return prepare(sql); };
    const read = []; const entriesOf = seat.round.entriesOf.bind(seat.round); seat.round.entriesOf = (r) => { read.push(toHex(r)); return entriesOf(r); };
    let end = Number(seat.round.now()) + 3600e3;   // every round is open still
    const book = createLeaveRounds({ round: seat.round, endOf: () => end, accepted: () => false, rows: 1000, decodeMost: 200, everyMs: 1, cacheMs: 0 });
    assert.ok(book.rounds().uncounted > 0, 'never free on a partial count');
    assert.equal((await settled(book)).rounds.length, 1500, 'the rounds it sits on, not the others');
    const once = pages;
    assert.ok(once <= Math.ceil(7500 / 1000) + 1, `${once} pages`);
    for (let i = 0; i < 20; i++) book.rounds();
    assert.deepEqual([pages, whole], [once, 0], 'the table is not read again');
    const id = add(true), other = add(false);
    const ids = new Set((await settled(book)).rounds.map((r) => r.id));
    assert.ok(ids.has(toHex(id)) && !ids.has(toHex(other)));
    assert.equal(pages, once);
    // drawn again without this seat: it owes that round nothing
    db.prepare('DELETE FROM signer_nodes WHERE round_id = ?').run(id); seat.round.recordSignerNodes(id, [new Uint8Array(randomBytes(32))]);
    assert.ok(!(await settled(book)).rounds.some((r) => r.id === toHex(id)));
    // over: all are free for good, and dropped
    end = Number(c.entryCloseMs) - 1e9; read.length = 0;
    const late = createLeaveRounds({ round: seat.round, endOf: () => 1, accepted: () => false, rows: 1000, decodeMost: 5000, everyMs: 1, cacheMs: 0 });
    assert.equal((await settled(late)).rounds.length, 0);
    late.stop(); book.stop();
  } finally { await seat.close(); }
});

test('kanban #7609: more committees recorded than it keeps between two asks: it counts from the start again and misses none', async () => {
  const { seat, add } = await bookOf(10);
  try {
    const book = createLeaveRounds({ round: seat.round, endOf: () => Number(seat.round.now()) + 3600e3, accepted: () => false, everyMs: 1, cacheMs: 0 });
    assert.equal((await settled(book)).rounds.length, 5);
    for (let i = 0; i < 50000; i++) seat.round.seatedSince.add(String(i));
    add(true);
    assert.equal(seat.round.seatedSince, null);
    assert.equal((await settled(book)).rounds.length, 6);
    book.stop();
  } finally { await seat.close(); }
});

test('kanban #7609: the door answers one address 30 times a minute, then 429', async () => {
  const seat = await serve(openStore(':memory:'), { port: 0, owner: { store: { read: () => ({ pubkey: '11'.repeat(32), claimedAtMs: 1 }), write: () => {}, writeCode: () => {} } } });
  try {
    const got = [];
    for (let i = 0; i < 32; i++) { const r = await fetch(`http://127.0.0.1:${seat.port}/owner/leave`); got.push(r.status); await r.arrayBuffer(); }
    assert.deepEqual([got.slice(0, 30).every((x) => x === 200), got.slice(30)], [true, [429, 429]]);
  } finally { await seat.close(); }
});
