// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104: GET /page-checks?node= (the login page's ask) and GET /page-states verified every row about their subjects in one piece, the first time after a start. Now
// in slices, the login page's ask ahead of the reads of other seats, each row once; with the rows verified, answered at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, decodePageCheck, pathHashOf, RESULT } from '../../arena-client/src/page-check.js';
import { createPageCheckBook } from '../src/page-checks.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HOSTED } from './plugins/hosted.js';

const hex = (b) => Buffer.from(b).toString('hex');
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const T0 = 1_800_000_000_000, ROWS = 200;
/** `n` checks about `subject` written as a seat holds them after a start: rows of the table, none read yet. */
function held(db, subject, n, from) {
  const put = db.prepare('INSERT INTO page_checks (subject, checker, at_ms, result, body, path, served) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < n; i++) {
    const checker = 1 + (i % 5);
    const body = hex(encodePageCheck({ subject, checker: keyOf(checker), bundle: Buffer.from('aa'.repeat(32), 'hex'), result: RESULT.MATCH, pathHash: pathHashOf('verify.html'),
      bodyHash: Buffer.from('bb'.repeat(32), 'hex'), atMs: from + i }, secretOf(checker)));
    put.run(hex(subject), hex(keyOf(checker)), from + i, RESULT.MATCH, body, null, null);
  }
}
const ONE = keyOf(98), TWO = keyOf(99);
function books() {
  const db = new DatabaseSync(':memory:');
  const calls = { n: 0 };
  const book = createPageCheckBook({ db, nowMs: () => T0 + 1000, decode: (b) => { calls.n += 1; return decodePageCheck(b); }, sliceMs: 0 });
  held(db, ONE, ROWS, T0 - 10000);
  held(db, TWO, ROWS, T0 - 5000);   // later than ONE's: a read since the beginning reaches them last
  return { db, book, calls, plain: createPageCheckBook({ db, nowMs: () => T0 + 1000 }) };
}

test('#6104 a read about a subject gives the loop its turns and says what the read in one piece says; verified rows are answered at once', { timeout: 110000 }, async () => {
  const { book, calls, plain } = books(), one = hex(ONE);
  let turns = 0, running = true;
  const turn = () => { if (running) { turns += 1; setImmediate(turn); } };
  setImmediate(turn);
  let by;
  try { by = await book.readAbout([one], { turn: 0 }); } finally { running = false; }
  assert.ok(turns >= ROWS / 2, `the loop had ${turns} turns for ${ROWS} rows`);
  assert.deepEqual(book.aboutOf(by.get(one)), plain.about(one));
  assert.deepEqual(book.stateOf(one, { rows: by.get(one) }), plain.stateOf(one));
  const again = book.readAbout([one], { turn: 0 });
  assert.ok(again instanceof Map, 'no wait when every row is verified');
  assert.equal(calls.n, ROWS);
});

test('#6104 the login page\'s ask goes ahead of the reads of other seats', { timeout: 110000 }, async () => {
  const { book, calls, plain } = books(), two = hex(TWO), order = [];
  const pull = book.sinceSliced(0, 2000).then((x) => { order.push('pull'); return x; });
  const ask = Promise.resolve(book.readAbout([two], { turn: 0 })).then((by) => { order.push('login page'); return by; });
  const [all, by] = await Promise.all([pull, ask]);
  assert.deepEqual(order, ['login page', 'pull']);
  assert.equal(all.length, 2 * ROWS); assert.deepEqual(book.aboutOf(by.get(two)), plain.about(two));
  assert.equal(calls.n, 2 * ROWS, 'what the ask verified the pull did not verify again');
});

test('#6104 this seat\'s own pull does not wait behind the reads of others', { timeout: 110000 }, async () => {
  const { book } = books(), order = [];
  function* one(name) { order.push(name); yield; }
  const reads = [1, 2, 3].map((i) => book.inTurn('a read', one(`read ${i}`)));
  const own = book.inTurn('the pull', one('pull'), { turn: 1 }), ask = book.inTurn('the login page', one('login page'), { turn: 0 });
  await Promise.all([...reads, own, ask]);
  assert.deepEqual(order, ['read 1', 'login page', 'pull', 'read 2', 'read 3']);   // the first was under way already
});

test('#6104 two asks about one subject at once share the work', { timeout: 110000 }, async () => {
  const { book, calls } = books(), one = hex(ONE);
  const [a, b] = await Promise.all([book.readAbout([one], { turn: 0 }), book.readAbout([one], { turn: 0 })]);
  assert.equal(calls.n, ROWS, `${calls.n} verifications for ${ROWS} rows and two askers`);
  assert.deepEqual(book.aboutOf(a.get(one)), book.aboutOf(b.get(one)));
});

/** One GET: its body, the longest stretch it kept the loop, and how long it took. */
async function asked(url) {
  let last = 0, longest = 0, running = true;
  const turn = () => { if (!running) return; const now = performance.now(); if (now - last > longest) longest = now - last; last = now; setImmediate(turn); };
  const began = last = performance.now();
  setImmediate(turn);
  let body;
  try { body = await (await fetch(url)).json(); } finally { running = false; }
  return { body, longest, took: performance.now() - began };
}
async function door(run) {
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true });
  try {
    held(node.round.db, node.round.pubkey, 600, Date.now() - 3600e3);   // about this node itself: /page-states says its state without a census
    await run(`http://127.0.0.1:${node.port}`, hex(node.round.pubkey));
  } finally { await node.close(); }
}

test('#6104 GET /page-checks?node= right after a start does not hold the thread in one piece', { timeout: 110000 }, async () => {
  await door(async (base, me) => {
    const got = await asked(`${base}/page-checks?node=${me}`);
    assert.equal(got.body.checks.length, 500); assert.equal(got.body.node, me);
    assert.ok(got.longest < got.took / 2, `the thread was held ${Math.round(got.longest)} ms of ${Math.round(got.took)} ms in one piece`);
    assert.deepEqual((await asked(`${base}/page-checks?node=${me}`)).body, got.body, 'the same answer once verified');
  });
});

test('#6104 GET /page-states right after a start does not hold the thread in one piece', { timeout: 110000 }, async () => {
  await door(async (base, me) => {
    const got = await asked(`${base}/page-states`);
    assert.equal(got.body.self.node, me);
    assert.ok(got.longest < got.took / 2, `the thread was held ${Math.round(got.longest)} ms of ${Math.round(got.took)} ms in one piece`);
    const again = await asked(`${base}/page-states`);
    assert.deepEqual({ ...again.body, atMs: 0 }, { ...got.body, atMs: 0 }, 'the same answer once verified');
  });
});
