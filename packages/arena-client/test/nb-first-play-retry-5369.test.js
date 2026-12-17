// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5369 (daily play test 2026-12-17, Next Block paid with a fresh wallet): the first PLAY was refused with "the round's entry closed ...
// before the deposit arrived: nothing was taken" - the welcome sats had to move into the round's federation and took longer than the entry left.
// A second PLAY reached the game. The page now joins the next round once by itself on exactly that refusal, for a stake its own join makes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const body = () => {
  const from = PAGE.indexOf('function hostedGameLobby(game) {');
  return PAGE.slice(from, PAGE.indexOf('window.ARENA_HOSTED_GAME_LOBBY = hostedGameLobby;', from));
};
const REFUSED = "this round's stake goes into a federation lock, and it was not made: the round's entry closed at 17:36:32 UTC before the deposit arrived: nothing was taken for this round. Tap PLAY again.";

test('#5369 the hosted lobby retries a join refused because the stake came after the close', () => {
  const b = body();
  const pred = /const retryMissed = [^\n]*\n/.exec(b);
  assert.ok(pred, 'retryMissed is defined in the hosted lobby');
  const paintHead = /const paint = \(\) => \{\n(\s*\{ const j0 = [\s\S]*?\} \}\n)/.exec(b);
  assert.ok(paintHead, 'paint looks at the refused join first');
  const run = ({ entersInGame = false, why = REFUSED, state = 'refused', stakeSats = 100, autoLeft = 1, ticks = 1 } = {}) => {
    const joins = [];
    const ctx = { entersInGame, autoLeft, tapped: '51051dee', String, Number, console: { log() {} },
      window: { ARENA_JOIN: { round: '51051dee', state, why }, ARENA_HOSTED_TAPPED: { round: '51051dee', stakeSats } } };
    ctx.join = (s, o) => { joins.push([s, o && o.auto]); };
    vm.runInNewContext(pred[0] + 'for (let i = 0; i < ' + ticks + '; i++) {' + paintHead[1] + '}', ctx);
    return { joins, autoLeft: ctx.autoLeft };
  };
  assert.deepEqual(run().joins, [[100, true]], 'joined once more, the same stake');
  assert.deepEqual(run({ ticks: 3 }).joins, [[100, true]], 'once per tap, not every paint');
  assert.deepEqual(run({ autoLeft: 0 }).joins, [], 'a second refusal is said, not retried');
  assert.deepEqual(run({ entersInGame: true }).joins, [], 'a stake chosen in the game is not retried here');
  assert.deepEqual(run({ why: 'the game servers did not answer' }).joins, [], 'other refusals as before');
  assert.deepEqual(run({ state: 'joining' }).joins, [], 'a join still going is left alone');
  assert.deepEqual(run({ stakeSats: 0 }).joins, [], 'a free kind waits for no deposit');
});

test('#5369 a player tap gives the join its one retry; the retry itself does not', () => {
  const b = body();
  assert.match(b, /const join = \(stakeSats, \{ auto = false \} = \{\}\) => \{\n\s*if \(!auto\) autoLeft = 1;/);
});
