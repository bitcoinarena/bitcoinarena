// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4163 (ruling #4442): the players' faucet book folds its past days - rows of a UTC day at least two days back that are settled become one
// aggregate per day and kind, welcome-once is kept as a set of accounts, today's and yesterday's rows (and pending / e-cash rows) stay, the totals
// keep their values, and a year at the caps fits in the one string saveBook() writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { constants as bufferConstants } from 'node:buffer';
import { foldPlayerBook, playerGrantDecide, playerGrantTotals, DAY_MS, PLAYER_DAY_CAP_SATS } from '../src/faucet.js';

const NOW = Date.UTC(2026, 11, 5, 12);
const acct = (n) => n.toString(16).padStart(64, '0');
const row = (n, daysBack, kind = 'topup', more = {}) => ({ account: acct(n), kind, ip: `198.51.100.${n % 250}`, sats: kind === 'welcome' ? 3000 : 300, atMs: NOW - daysBack * DAY_MS, hash: acct(n + 1e6), ...more });

test('#4163 past days fold into aggregates; today, yesterday, pending and e-cash rows stay; nothing is lost', () => {
  const players = [row(1, 5, 'welcome'), row(2, 5), row(3, 3), row(4, 2), row(5, 1), row(6, 0, 'welcome'), row(7, 4, 'topup', { pending: true }), row(8, 6, 'welcome', { ecash: true })];
  const before = playerGrantTotals({ players }, NOW);
  const { book, archive } = foldPlayerBook({ players, unsure: [] }, NOW);
  const archived = [...archive.values()].flat();
  assert.deepEqual(book.players.map((p) => p.account).sort(), [acct(5), acct(6), acct(7), acct(8)].sort(), 'kept: yesterday, today, pending, e-cash');
  assert.equal(archived.length + book.players.length, players.length, 'every row is kept or archived');
  assert.ok(book.welcomed.includes(acct(1)), 'a folded welcome is remembered');
  const after = playerGrantTotals(book, NOW);
  assert.equal(after.totalSats, before.totalSats);
  assert.equal(after.returning.grants, before.returning.grants);
  assert.equal(after.newAccounts.grants, before.newAccounts.grants);
  assert.equal(after.newAccounts.accounts, before.newAccounts.accounts);
  assert.equal(after.returning.accountsOf, 'top-ups in the last 2 days');
  // welcome-once holds for a folded welcome
  const d = playerGrantDecide({ kind: 'welcome', account: acct(1), ip: '203.0.113.9', invoiceSats: 3000, nowMs: NOW }, book);
  assert.equal(d.ok, false);
  assert.match(d.why, /already has its welcome/);
  // folding again changes nothing
  assert.equal(foldPlayerBook(book, NOW).archive.size, 0);
});

test('#4163 a year of top-ups at the caps fits in the one string saveBook() writes', () => {
  const perDay = Math.floor(PLAYER_DAY_CAP_SATS / 300);
  let book = { players: [], unsure: [] };
  let n = 0;
  for (let day = 365; day >= 0; day--) {
    const rows = [];
    for (let i = 0; i < (day < 3 ? perDay : 40); i++) rows.push(row(++n, day));
    book = foldPlayerBook({ ...book, players: [...book.players, ...rows] }, NOW).book;
  }
  // the kept rows are at most three days at the caps, plus one aggregate per day and kind
  const size = JSON.stringify(book, null, 1).length;
  console.log(`  MEASURED: ${book.players.length} rows kept, ${book.playerDays.length} day aggregates, ${(size / 1e6).toFixed(1)} MB`);
  assert.ok(book.players.length <= 3 * perDay);
  assert.ok(size < bufferConstants.MAX_STRING_LENGTH / 4);
});
