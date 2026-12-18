// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5168: GET /page-checks?node= took 2-4 s on the loop - every request read up to 2000 kept checks and verified each one's BIP-340
// signature again (twice: about() and stateOf()). A kept check's read is a pure function of its signed bytes: read once, by those bytes.
// Counted, not timed: the decoder is handed in and its calls are counted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, decodePageCheck, pathHashOf, RESULT, STATE } from '../../arena-client/src/page-check.js';
import { createPageCheckBook } from '../src/page-checks.js';

const hex = (b) => Buffer.from(b).toString('hex');
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const NOW = 1_800_000_000_000;
const SUBJECT = keyOf(9);
const signed = ({ checker, result = RESULT.MATCH, atMs, body = 'bb'.repeat(32) }) =>
  hex(encodePageCheck({ subject: SUBJECT, checker: keyOf(checker), bundle: Buffer.from('aa'.repeat(32), 'hex'), result, pathHash: pathHashOf('verify.html'), bodyHash: Buffer.from(body, 'hex'), atMs }, secretOf(checker)));

function bookWithCount() {
  const db = new DatabaseSync(':memory:');
  let now = NOW;
  const census = new Set([1, 2, 3, 4, 9].map((i) => hex(keyOf(i))));
  const calls = { n: 0 };
  const decode = (b) => { calls.n++; return decodePageCheck(b); };
  const book = createPageCheckBook({ db, nowMs: () => now, isCensusNode: (k) => census.has(k), decode });
  return { db, book, calls, setNow: (t) => { now = t; } };
}

test('#5168 a kept check is verified once, not on every read of the book', () => {
  const { book, calls } = bookWithCount();
  for (let c = 1; c <= 3; c++) for (let i = 0; i < 20; i++) assert.equal(book.take(signed({ checker: c, atMs: NOW - 3600e3 - i * 60e3 })).kept, true);
  const subject = hex(SUBJECT);
  const first = book.about(subject).length;
  assert.equal(first, 60);
  const after1 = calls.n;
  assert.equal(after1, 60, 'the first read verifies each kept check once');
  for (let i = 0; i < 50; i++) { book.about(subject); book.stateOf(subject); book.since(0); }
  assert.equal(calls.n, after1, '150 more reads verify nothing again (before #5168: 60 x 150 = 9000 signature checks)');
  assert.equal(book.stateOf(subject).state, STATE.MATCHES);
});

test('#5168 the kept reads never serve a stale answer: a new check counts at once, a pruned one is gone, a forged row stays refused', () => {
  const { db, book, calls, setNow } = bookWithCount();
  const subject = hex(SUBJECT);
  for (let c = 1; c <= 3; c++) book.take(signed({ checker: c, atMs: NOW - 3600e3 }));
  assert.equal(book.stateOf(subject).state, STATE.MATCHES);
  // a new mismatch from a fourth checker: read afresh (one more decode), the state answers it at once
  const before = calls.n;
  book.take(signed({ checker: 4, result: RESULT.MISMATCH, atMs: NOW - 60e3, body: 'cc'.repeat(32) }));
  const st = book.stateOf(subject);
  assert.equal(st.mismatches.length, 1, 'the new mismatch is in the answer');
  assert.ok(calls.n > before, 'the new bytes were read');
  // a row whose signature does not stand (written straight into the db with one byte changed) is refused on every read
  const good = signed({ checker: 2, atMs: NOW - 120e3 });
  const bad = good.slice(0, -2) + (good.endsWith('00') ? '01' : '00');
  db.prepare('INSERT INTO page_checks (subject, checker, at_ms, result, body, path, served) VALUES (?, ?, ?, ?, ?, ?, ?)').run(subject, hex(keyOf(2)), NOW - 120e3, 0, bad, null, null);
  for (let i = 0; i < 3; i++) assert.equal(book.about(subject).some((c) => c.hex === bad), false, 'a forged row is never read as valid');
  // pruned (everything older than 2 days for non-mismatches): gone from the answer although its read is kept
  setNow(NOW + 3 * 86400e3);
  book.prune();
  assert.equal(book.about(subject).filter((c) => c.result === RESULT.MATCH).length, 0, 'pruned matches are not answered from the kept reads');
  // a returned check is a copy: changing it does not change the next read
  const one = book.about(subject)[0];
  one.valid = false; one.result = 99;
  assert.notEqual(book.about(subject)[0].result, 99);
});
