// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90-page-settle #1 (P8, P1 - the gap the #2719 fix left open for MARKETS ON A GAME): one seat's bare VOID on GET /outcome
// for a market whose outcome is a game's source round (gameSource) is drawn by marketLines as the decided result - state 'void',
// final, "every stake comes back" - with no evidence and no clock check: the #2719 deadline guard runs only for `!p.market.gameSource`
// (market.js VOID branch) and checkMarketOutcome answers a gameOutcome.void "not checked here". index.html refundOrderKeys() then
// counts the 'void' line as a refund-only order, and closeRefundOnly marks the collect record done ("payout: none: the order is
// refunded whole") as soon as the stake is credited - whatever payout the honest seats' settlement still owes the winner.
// SAFE: a seat's VOID for a market on a game that this page did not verify is never drawn as a decided 'void', and never makes the
// order refund-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import { marketLines } from '../src/market.js';

const INDEX = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(INDEX, 'utf8');
const kFrom = HTML.indexOf('    function refundOrderKeys() {');
const KSRC = HTML.slice(kFrom, HTML.indexOf('    const unfilledPickKeys', kFrom));

const R = '5e'.repeat(32), ME = 'aa'.repeat(32), SRC = 'c0'.repeat(32);

test('one seat\'s unverified VOID for a market on a game is not a decided refund-only result', () => {
  const now = Date.now();
  // a market on a game's source round (protocol 6): Up wins when the source round closes above its open
  const market = { name: 'ticktock-updown', outcomes: ['Up', 'Down'], attestors: [], threshold: 0,
    gameSource: { sourceGameId: 'ab'.repeat(32), mapping: [0, 1] }, terms: { resolveAfterCloseMs: 900000n, deadlineAfterResolveMs: 3600000n } };
  const pick = { roundIdHex: R, entryIdHex: ME, market, pick: 0, stakeMsat: '100000', entryCloseMs: String(now - 60000), sourceRoundIdHex: SRC, order: { index: 0 } };
  // the one lying seat's whole answer: no source result, no signatures, the pick's row so the page keeps it
  const lie = { round: R, state: 'VOID', why: 'its source round refunds it', gameOutcome: { void: true, why: 'its source round refunds it' },
    table: { rows: [{ entryId: ME }] } };
  const [line] = marketLines({ picks: [pick], outcomes: new Map([[R, lie]]), nowMs: now });
  console.log('  LINE:', JSON.stringify({ state: line.state, final: line.final, text: line.text }));

  // 2.0 (kanban #4146 port): the page has no refundOrderKeys - the line is the whole sink here
  let keys = new Set();
  if (kFrom >= 0) {
    const storage = { getItem: (k) => (k === 'arena.market.picks' ? JSON.stringify([{ roundIdHex: R, entryIdHex: ME, pick: 0, order: { index: 0 } }]) : null) };
    const keysFn = pageFunction(INDEX, ['window'], [KSRC], 'return refundOrderKeys;');
    keys = keysFn({ sessionStorage: storage, ARENA_MARKET_LINES: () => [line] })();
    console.log('  REFUND-ONLY KEYS:', JSON.stringify([...keys]));
  }

  assert.notEqual(line.state, 'void', `one seat's unverified VOID, entries closed a minute ago, is drawn as the decided result: ${line.text}`);
  assert.equal(keys.size, 0, 'the order is counted refund-only: its record closes "payout: none" once the stake is credited');
});
