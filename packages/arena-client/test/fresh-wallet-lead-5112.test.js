// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5112 (daily play test 2026-12-16 01:19Z, Next Block paid, a new wallet): the page picked a round whose entry closed 48 s after the tap
// while the wallet's welcome sats were still arriving - "the round's entry closed at 01:20:02 UTC before the deposit arrived". A paid kind's round
// for a wallet whose money is still arriving (or not read yet) is picked with at least 2 minutes of entry left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

test('#5112 a paid pick for a wallet whose money is still arriving leaves at least 2 minutes', () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  const body = PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
  const m = /(const leadFor = [^\n]*\n)\s*(const pickOf = [^\n]*\n)/.exec(body);
  assert.ok(m, 'leadFor and pickOf');
  const seen = [];
  const run = (bal, stakeSats) => {
    seen.length = 0;
    const ctx = { window: { ARENA_WALLET_BALANCE: bal }, id: 'aa', ownSeen: false, ownPlays: () => false, minLeftMs: 45000, Number, Math, headToHead: false, waitingSeen: { ids: null }, noDay: new Set(),   // kanban #5380: Next Block, not head-to-head; #5381: the rounds skipped for no day
      ARENACLIENT: { toHex: (x) => x, hostedPick: (rows, o) => { seen.push(o.minLeftMs); return rows[0] || null; } } };
    vm.runInNewContext(m[1] + m[2] + 'result = pickOf([{ contract: { gameId: "aa" } }], ' + stakeSats + ');', ctx);
    return seen[0];
  };
  assert.equal(run({ sats: 300, arriving: 300, pending: 0 }, 100), 120000);
  assert.equal(run(undefined, 100), 120000);
  assert.equal(run({ sats: 3000, arriving: 0, pending: 0 }, 100), 45000);
  assert.equal(run({ sats: 0, arriving: 300 }, 0), 45000, 'a free kind waits for nothing');
});
