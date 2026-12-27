// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104: GET /page-checks?since= verifies every row it answers with, once a process. Right after a start that was up to 2,000 signatures in one piece on the seat's
// one thread, for each pull of another seat that came first. Now in slices, one asker's read at a time, the same answer.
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
const SUBJECT = keyOf(99);
const signed = (checker, atMs) => hex(encodePageCheck({ subject: SUBJECT, checker: keyOf(checker), bundle: Buffer.from('aa'.repeat(32), 'hex'), result: RESULT.MATCH,
  pathHash: pathHashOf('verify.html'), bodyHash: Buffer.from('bb'.repeat(32), 'hex'), atMs }, secretOf(checker)));
/** `n` checks written as a seat holds them after a start: rows of the table, none read yet. */
function held(db, n, from) {
  const put = db.prepare('INSERT INTO page_checks (subject, checker, at_ms, result, body, path, served) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < n; i++) put.run(hex(SUBJECT), hex(keyOf(1 + (i % 5))), from + i, RESULT.MATCH, signed(1 + (i % 5), from + i), i % 7 ? null : 'verify.html', null);
}
const ROWS = 200;
function books() {
  const db = new DatabaseSync(':memory:');
  const calls = { n: 0 };
  const book = createPageCheckBook({ db, decode: (b) => { calls.n += 1; return decodePageCheck(b); }, sliceMs: 0 });
  held(db, ROWS, 1_800_000_000_000);
  return { db, book, calls, plain: createPageCheckBook({ db }) };
}

test('#6104 the sliced read since a time answers as the read in one piece, and gives the loop its turns', { timeout: 110000 }, async () => {
  const { book, plain } = books();
  let turns = 0, running = true;
  const turn = () => { if (running) { turns += 1; setImmediate(turn); } };
  setImmediate(turn);
  let got;
  try { got = await book.sinceSliced(0, 2000); } finally { running = false; }
  assert.equal(got.length, ROWS);
  assert.equal(JSON.stringify(got.map(book.wire)), JSON.stringify(plain.since(0).map(plain.wire)));
  assert.deepEqual(got, plain.since(0));
  assert.ok(turns >= ROWS / 2, `the loop had ${turns} turns for ${ROWS} rows`);
  assert.deepEqual(await book.sinceSliced(1_800_000_000_000 + ROWS - 11, 4), plain.since(1_800_000_000_000 + ROWS - 11, 4), 'the time and the limit as before');
});

test('#6104 two askers at once share the work: each row is verified once, and both get the whole answer', { timeout: 110000 }, async () => {
  const { book, calls, plain } = books();
  const [a, b] = await Promise.all([book.sinceSliced(0, 2000), book.sinceSliced(0, 2000)]);
  assert.equal(calls.n, ROWS, `${calls.n} verifications for ${ROWS} rows and two askers`);
  assert.deepEqual(a, plain.since(0)); assert.deepEqual(b, a);
});

test('#6104 GET /page-checks?since= right after a start does not hold the thread in one piece', { timeout: 110000 }, async () => {
  const store = openStore(':memory:');
  const node = await serve(store, { plugins: HOSTED, port: 0, funded: () => true });
  try {
    const from = Date.now() - 3600e3;
    held(node.round.db, 600, from);
    let last = 0, longest = 0, running = true;
    const turn = () => { if (!running) return; const now = performance.now(); if (now - last > longest) longest = now - last; last = now; setImmediate(turn); };
    const began = last = performance.now();
    setImmediate(turn);
    let body;
    try { body = await (await fetch(`http://127.0.0.1:${node.port}/page-checks?since=${from - 1}`)).json(); } finally { running = false; }
    const took = performance.now() - began;
    assert.equal(body.checks.length, 600); assert.equal(body.more, false);
    assert.ok(longest < took / 2, `the thread was held ${Math.round(longest)} ms of ${Math.round(took)} ms in one piece`);
  } finally { await node.close(); }
});
