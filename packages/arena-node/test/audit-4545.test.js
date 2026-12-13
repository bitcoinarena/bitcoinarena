// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4545 - wf20-c0-pat-faucet-1 (audit #1489, P5; bypass of #4163 by #4494): the fold must keep the players' book bounded - a year of top-ups at the
// caps fits in the one string saveBook() writes (the #4163 promise), and the SQLite book (#4451) a grant reads whole does not grow by one row
// per folded grant forever. Since #4494 every folded row's hash stays in book.foldedHashes: ~33,333 rows a day at the caps, never trimmed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants as bufferConstants } from 'node:buffer';
import { foldPlayerBook, foldedHashSet, playerInvoiceFresh, DAY_MS, PLAYER_DAY_CAP_SATS } from '../src/faucet.js';
import { openFaucetBookStore } from '../src/faucet-book-store.js';

const NOW = Date.UTC(2026, 11, 12, 12);
const hex = (n) => n.toString(16).padStart(64, '0');
const perDay = Math.floor(PLAYER_DAY_CAP_SATS / 300);   // top-ups of 300 sat at the day cap
let n = 0;
const dayRows = (daysBack) => Array.from({ length: perDay }, () => { n++; return { account: hex(n % 5000), kind: 'topup', ip: `198.51.${(n >> 8) % 250}.${n % 250}`, sats: 300, atMs: NOW - daysBack * DAY_MS + (n % 1000), hash: hex(1e9 + n) }; });

test('a folded day at the caps adds a bounded amount to the book: a year still fits (#4163)', () => {
  let book = { players: [], unsure: [] };
  book = foldPlayerBook({ ...book, players: [...book.players, ...dayRows(5)] }, NOW).book;
  const one = JSON.stringify(book, null, 1).length;
  book = foldPlayerBook({ ...book, players: [...book.players, ...dayRows(4)] }, NOW).book;
  const two = JSON.stringify(book, null, 1).length;
  const perFoldedDay = two - one, year = 365 * perFoldedDay;
  console.log(`  MEASURED: one folded day at the caps adds ${perFoldedDay} chars (foldedHashes ${book.foldedHashes.length} after 2 days); a year ${(year / 1e6).toFixed(0)} MB; bound ${(bufferConstants.MAX_STRING_LENGTH / 4 / 1e6).toFixed(0)} MB`);
  assert.ok(year < bufferConstants.MAX_STRING_LENGTH / 4, `a year of folded days at the caps adds ${(year / 1e6).toFixed(0)} MB to the book`);
});

test('the SQLite book a grant reads whole does not keep a row per folded grant', () => {
  const st = openFaucetBookStore(':memory:');
  const b = st.read(); b.players = dayRows(6); b.unsure = []; st.save(b);
  const { book, archive } = foldPlayerBook(st.read(), NOW); st.save(book, { archive });
  const rows = Number(st.db.prepare('SELECT COUNT(*) AS n FROM book_rows').get().n);
  console.log(`  MEASURED: book_rows after folding one day of ${perDay} grants: ${rows} (each read() by every grant parses them all)`);
  assert.ok(rows < perDay / 10, `${rows} rows stay in the book a grant reads for one folded day`);
});

test('kanban #4545: the last folded days\' hashes stay known, older ones leave; an old or future-dated invoice is refused', () => {
  const r = (daysBack, h) => ({ account: hex(7), kind: 'topup', ip: '198.51.100.7', sats: 300, atMs: NOW - daysBack * DAY_MS, hash: h });
  let { book } = foldPlayerBook({ players: [r(2, hex(2)), r(3, hex(3)), r(4, hex(4))], unsure: [], foldedHashes: [hex(99)] }, NOW);
  assert.ok(foldedHashSet(book).has(hex(2)) && foldedHashSet(book).has(hex(3)), 'the last folded days are kept');
  assert.ok(!foldedHashSet(book).has(hex(4)), 'a hash four days back leaves');
  assert.ok(foldedHashSet(book).has(hex(99)), 'a bare hash from before is kept for now');
  ({ book } = foldPlayerBook({ ...book, players: [r(0, hex(5)), r(2, hex(6))] }, NOW + 2 * DAY_MS));
  assert.ok(!foldedHashSet(book).has(hex(99)) && !foldedHashSet(book).has(hex(2)), 'and leaves two days on');
  assert.ok(foldedHashSet(book).has(hex(5)) && !foldedHashSet(book).has(hex(6)), 'a row of the new two-days-back is kept, one four days back is not');
  const s = (ms) => String(Math.floor(ms / 1000));
  assert.equal(playerInvoiceFresh({ timestamp: s(NOW - 60000), expiry: '3600' }, NOW).ok, true);
  assert.equal(playerInvoiceFresh({ timestamp: s(NOW - 13 * 3600000), expiry: String(365 * 86400) }, NOW).ok, false, 'made 13 h ago');
  assert.equal(playerInvoiceFresh({ timestamp: s(NOW - 7200000), expiry: '3600' }, NOW).ok, false, 'expired');
  assert.equal(playerInvoiceFresh({ timestamp: s(NOW + 86400000), expiry: '3600' }, NOW).ok, false, 'dated a day ahead');
  assert.equal(playerInvoiceFresh({ timestamp: 'x' }, NOW).ok, false);
});
