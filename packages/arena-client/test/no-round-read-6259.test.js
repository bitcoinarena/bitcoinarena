// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6259 (measured on a test network 12-23, new browser, 500 KB/s: the tile said "No round is open right now" for about 46 s while rounds were open): the sentence is
// said only once the list is read and holds no round of the game; before that the tile says what it waits for, with its bar running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tileWords } from '../src/handoff.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const from = PAGE.indexOf('const saidWhenRead = (said) => {'), to = PAGE.indexOf('const openRows = () =>', from);
const made = (window, askedAt = 900, tapStakes = true) => new Function('window', 'ids', 'ARENACLIENT', 'Date', 'askedAt', 'tapStakes', `${PAGE.slice(from, to)}return saidWhenRead;`)(window, new Set(['ab']), { toHex: (x) => x }, { now: () => 1000 }, askedAt, tapStakes);
const NONE = () => tileWords({ open: false, sinceMs: 6000 });

test('#6259 not read yet: loading, with the bar; listed and not joinable yet: getting it ready; read and none: no round', () => {
  assert.ok(from > 0 && to > from, 'the page says "No round is open" before it has read the list');
  assert.match(NONE().words, /^No round is open/);
  const row = (gameId, entryCloseMs) => ({ contract: { gameId }, entryCloseMs });
  assert.deepEqual(made({})(NONE()), { words: 'Loading the rounds …', done: 0, of: 4, busy: true, bad: false });
  // a list asked before the game was tapped does not speak for it
  assert.equal(made({ ARENA_LOBBY_ANSWERED_AT: 5, ARENA_LOBBY_READ_FROM: 100, ARENA_GAME_SINCE: 200, ARENA_LOBBY_ROWS: [] })(NONE()).words, 'Loading the rounds …');
  assert.match(made({ ARENA_LOBBY_ANSWERED_AT: 5, ARENA_LOBBY_READ_FROM: 300, ARENA_GAME_SINCE: 200, ARENA_LOBBY_ROWS: [] })(NONE()).words, /^No round is open/);
  assert.equal(made({ ARENA_LOBBY_ANSWERED_AT: 5, ARENA_LOBBY_ROWS: [row('ab', 5000)] })(NONE()).words, 'Getting the next round ready …');
  for (const rows of [[], [row('cd', 5000)], [row('ab', 500)]]) assert.match(made({ ARENA_LOBBY_ANSWERED_AT: 5, ARENA_LOBBY_ROWS: rows })(NONE()).words, /^No round is open/);
  const other = { words: 'Entering the round …', done: 2, of: 4 };
  assert.equal(made({})(other), other);
});

test('#6259 the tile\'s words go through it, and the page notes when a game was chosen and which read answered', () => {
  assert.match(PAGE, /const tile = ARENACLIENT\.tileWords\([\s\S]{0,1500}?says\(saidWhenRead\(\{ \.\.\.tile/);
  assert.match(PAGE, /const says = \(said, price = false\) => \{ tileState\(game, said\);/);
  assert.match(PAGE, /window\.ARENA_GAME_SINCE = Date\.now\(\);/);
  assert.match(PAGE, /if \(seatHeard\(g\)\) window\.ARENA_LOBBY_HEARD_FROM = Math\.max\(window\.ARENA_LOBBY_HEARD_FROM \|\| 0, askedAt\);/);
  assert.match(PAGE, /if \(readSpeaks\(g\)\) window\.ARENA_LOBBY_READ_FROM = Math\.max\(window\.ARENA_LOBBY_READ_FROM \|\| 0, askedAt\);/);
});

test('#6259 a read no seat answered, and one with an open round still without its contract, do not speak; an empty answer does', () => {
  const at = PAGE.indexOf('const seatHeard = (g) => '), line = PAGE.slice(at, PAGE.indexOf(';\n', at) + 1);
  assert.ok(at > 0, 'the page takes any finished read for "none open"');
  const speaks = new Function(`${line}return readSpeaks;`)();
  assert.equal(speaks({ rows: [], failed: ['a', 'b'], asked: 2 }), false, 'every seat failed');
  assert.equal(speaks({ rows: [], failed: [], asked: 2, why: { openMissing: 1 } }), false, 'a named round\'s contract is not here');
  assert.equal(speaks({ rows: [], pending: true }), false);
  assert.equal(speaks({ rows: [], failed: ['a'], asked: 2, why: { openMissing: 0 } }), true);
});

test('#6259 a minute without a read that speaks, on a tile whose tap stakes nothing: no node heard is said; a heard one means no round', () => {
  const gone = { words: 'The game’s nodes do not answer. Tap to try again.', done: null, of: 0, busy: false, bad: true };
  assert.deepEqual(made({}, 1000 - 61000, false)(NONE()), gone);
  // a node was heard since the tap, one round it named has no contract: not "do not answer"
  assert.match(made({ ARENA_LOBBY_HEARD_FROM: 500, ARENA_GAME_SINCE: 400 }, 1000 - 61000, false)(NONE()).words, /^No round is open/);
  assert.deepEqual(made({ ARENA_LOBBY_HEARD_FROM: 300, ARENA_GAME_SINCE: 400 }, 1000 - 61000, false)(NONE()), gone, 'heard before the tap only');
});

test('#6259 a tile whose tap stakes is never said to be over by this: its own wait ends it', () => {
  assert.equal(made({}, 1000 - 61000, true)(NONE()).words, 'Loading the rounds …');
});
