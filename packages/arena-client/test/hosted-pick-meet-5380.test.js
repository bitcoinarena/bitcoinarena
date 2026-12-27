// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5380 (WebKit daily on the live page 2026-12-18 00:09:00Z, RPS paid): two players tapped Play for 100 sat in the same second and the
// page picked different rounds for them (c1d121a9, closing 150 s later, and ab5f3b06, 210 s later); each sat alone and both rounds voided.
// The pick of a head-to-head kind must not depend on the player's own wallet or on the order the seats' listings came in: every page picks the
// same round from the same rows - a round with a waiting player first, then the earliest entry close with the lead, ties by round id.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hostedPick } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = (id, closeMs, stakeSats) => ({ id, entryCloseMs: closeMs, free: stakeSats === 0, stakeMsat: String(stakeSats * 1000) });
const NOW = 1_797_552_540_000;   // 00:09:00Z

test('#5380 two rounds of a kind closing together: the same one for every page, whatever order the listings came in', () => {
  const a = R('ab5f3b06', NOW + 150000, 100), b = R('c1d121a9', NOW + 150000, 100);
  assert.equal(hostedPick([a, b], { stakeSats: 100, nowMs: NOW, minLeftMs: 120000 }).id, 'ab5f3b06');
  assert.equal(hostedPick([b, a], { stakeSats: 100, nowMs: NOW, minLeftMs: 120000 }).id, 'ab5f3b06');
  // and the fallback (none with the lead) too: the last to close, ties by id
  const c = R('77', NOW + 30000, 100), d = R('11', NOW + 30000, 100);
  assert.equal(hostedPick([c, d], { stakeSats: 100, nowMs: NOW, minLeftMs: 120000 }).id, '11');
  assert.equal(hostedPick([d, c], { stakeSats: 100, nowMs: NOW, minLeftMs: 120000 }).id, '11');
});

test('#5380 a round where a player already waits is picked before an emptier one that closes sooner', () => {
  const rows = [R('soon', NOW + 150000, 100), R('later', NOW + 210000, 100), R('tooSoon', NOW + 60000, 100)];
  assert.equal(hostedPick(rows, { stakeSats: 100, nowMs: NOW, minLeftMs: 120000 }).id, 'soon');
  assert.equal(hostedPick(rows, { stakeSats: 100, nowMs: NOW, minLeftMs: 120000, waiting: new Set(['later']) }).id, 'later');
  // a waiting round without the lead is not taken over one that has it; a waiting round of another stake is not this kind's
  assert.equal(hostedPick(rows, { stakeSats: 100, nowMs: NOW, minLeftMs: 120000, waiting: new Set(['tooSoon']) }).id, 'soon');
  assert.equal(hostedPick([...rows, R('w1000', NOW + 200000, 1000)], { stakeSats: 100, nowMs: NOW, minLeftMs: 120000, waiting: new Set(['w1000']) }).id, 'soon');
});

test('#5380 the hosted lobby gives a head-to-head kind one lead for every player, not one that hangs on his own wallet', () => {
  const line = PAGE.split('\n').find((l) => l.includes('const leadFor = (stakeSats) =>'));
  assert.ok(line, 'the lobby has its leadFor');
  assert.match(line, /headToHead/, 'a head-to-head paid kind takes the same lead whatever the wallet says');
  // with a funded wallet (nothing arriving) and with sats still arriving, the same lead: evaluated in a sandbox
  const lead = (bal, h2h) => new Function('window', 'minLeftMs', 'headToHead', line.trim().replace(/^const leadFor = /, 'return ').replace(/;\s*$/, ''))(
    { ARENA_WALLET_BALANCE: bal }, 45000, h2h);
  assert.equal(lead({ arriving: 0, pending: 0 }, true)(100), lead({ arriving: 5, pending: 0 }, true)(100));
  assert.equal(lead(null, true)(100), 120000);
  // Next Block (not head-to-head) keeps its short lead for a funded wallet (#5119: its rounds are listed ~122 s ahead)
  assert.equal(lead({ arriving: 0, pending: 0 }, false)(100), 45000);
  assert.equal(lead({ arriving: 0, pending: 0 }, true)(0), 45000, 'a free kind keeps the short lead');
});

test('#5380 the lobby hands the rounds a player waits in to the pick', () => {
  const line = PAGE.split('\n').find((l) => l.includes('const pickOf = (rows, stakeSats, older = false) =>'));
  assert.ok(line && /waiting/.test(line), 'pickOf passes the waiting rounds to hostedPick');
});
