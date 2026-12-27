// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104 (measured on live seats 2026-12-23): every 10 minutes a seat pulls up to 2,000 page checks from each of four seats and verified every signature, held or not,
// on its one thread. A check held byte for byte - every signed field and the signature - is not verified again; anything else is, as before.
// Counted, not timed: the decoder that verifies is handed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodePageCheck, decodePageCheck, pathHashOf, RESULT } from '../../arena-client/src/page-check.js';
import { createPageCheckBook } from '../src/page-checks.js';

const hex = (b) => Buffer.from(b).toString('hex');
const secretOf = (i) => Uint8Array.from(Buffer.alloc(32, i));
const keyOf = (i) => schnorr.getPublicKey(secretOf(i));
const NOW = 1_800_000_000_000;
const SUBJECT = keyOf(99);
const signed = ({ checker, result = RESULT.MATCH, atMs, body = 'bb'.repeat(32) }) =>
  hex(encodePageCheck({ subject: SUBJECT, checker: keyOf(checker), bundle: Buffer.from('aa'.repeat(32), 'hex'), result, pathHash: pathHashOf('verify.html'), bodyHash: Buffer.from(body, 'hex'), atMs }, secretOf(checker)));
const flip = (h, at) => h.slice(0, at) + (h[at] === '0' ? '1' : '0') + h.slice(at + 1);

function bookWithCount() {
  const db = new DatabaseSync(':memory:');
  const census = new Set(Array.from({ length: 20 }, (_, i) => hex(keyOf(i + 1))));
  const calls = { n: 0 };
  const decodeTaken = (t) => { calls.n += 1; return decodePageCheck(t); };
  const book = createPageCheckBook({ db, nowMs: () => NOW, isCensusNode: (k) => census.has(k), decodeTaken });
  return { db, book, calls, census };
}

test('#6104 a check held byte for byte is not verified again: 2,000 held ones cost no verification', { timeout: 110000 }, () => {
  const { db, book, calls } = bookWithCount();
  const all = [];
  for (let c = 1; c <= 10; c++) for (let i = 0; i < 200; i++) all.push(signed({ checker: c, result: i % 9 ? RESULT.MATCH : RESULT.NO_ANSWER, atMs: NOW - 3600e3 - i * 60e3 }));
  for (const t of all) assert.equal(book.take(t).kept, true);
  calls.n = 0;
  for (const [i, t] of all.entries()) {
    const got = book.take(i % 2 ? t : t.toUpperCase(), { path: 'verify.html' });
    assert.equal(got.ok, true); assert.equal(got.kept, false);
    if (i % 101 === 0) assert.deepEqual(got.check, decodePageCheck(t), 'the same fields as a verified read gives');
  }
  assert.equal(calls.n, 0, `${calls.n} of ${all.length} held checks were verified again`);
  // and that nothing verifies them is seen from outside: a held row with a broken signature, given as it is held, is taken as held
  const broken = flip(all[0], all[0].length - 1);
  db.prepare('UPDATE page_checks SET body = ? WHERE body = ?').run(broken, all[0]);
  assert.equal(book.take(broken).ok, true);
  assert.equal(book.about(hex(SUBJECT)).some((c) => c.hex === broken), false, 'a read of the book still verifies it, and refuses it');
});

test('#6104 a check with a held id but another content is verified, as is one not held', () => {
  const { book, calls, census } = bookWithCount();
  const held = signed({ checker: 1, atMs: NOW - 60e3 });
  assert.equal(book.take(held).kept, true); assert.equal(calls.n, 1, 'not held: verified');
  // same subject, checker and time, properly signed, another result
  const other = signed({ checker: 1, result: RESULT.MISMATCH, atMs: NOW - 60e3, body: 'cc'.repeat(32) });
  const got = book.take(other);
  assert.equal(calls.n, 2); assert.equal(got.ok, true); assert.equal(got.kept, false, 'one check of a pair and time, as before'); assert.equal(got.check.result, RESULT.MISMATCH);
  // one character of the signature, and one of a field, without signing again
  for (const bad of [flip(held, held.length - 3), flip(held, 205)]) {
    const r = book.take(bad);
    assert.equal(r.ok, false); assert.equal(r.status, 400); assert.match(r.why, /signature does not stand/);
  }
  assert.equal(calls.n, 4);
  // the other rules still hold for a held one: its checker left the census
  census.delete(hex(keyOf(1)));
  assert.equal(book.take(held).status, 409); assert.equal(calls.n, 4);
});
