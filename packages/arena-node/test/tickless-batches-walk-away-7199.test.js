// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// WHAT A RUN'S BATCHES HOLD DECIDES WHETHER IT WAS PLAYED, not how many there are (kanban #7199).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runWalkAway, factsOf, drivenTicks, idleTicks } from './walk-away-fixture.js';
import { rand, GENESIS_HASH } from './window-fixture.js';

const FORFEITS = [['FORFEIT/0'], ['FORFEIT/0']];
const play = async (what, over) => { const r = await runWalkAway(over); console.log(`  FACTS (${what}):`, factsOf(r)); return r; };
/** Signed FORFEIT 0 at both seats, and FINAL as that: the stake is lost for good, not handed back. */
const walkedAway = (r) => { assert.deepEqual(r.results, FORFEITS, r.why); assert.deepEqual(r.later.at(-1).states, ['FINAL', 'FINAL'], r.later.at(-1).why); };
const noTicks = { batch: {} };

// THE SAME RUN WITH BATCHES THAT CARRY NO TICK: what the marks commit to holds no input either
for (const [what, sends] of [
  ['one batch of no ticks and a first mark that names it', [noTicks, { mark: {} }]],
  ['three batches of no ticks and a first mark that names the last', [noTicks, noTicks, noTicks, { mark: {} }]],
  ['one batch of no ticks and a first mark over the first of the chain', [noTicks, { mark: { over: GENESIS_HASH } }]],
  ['one batch of no ticks and a second, later mark over it', [noTicks, { mark: {} }, { mark: { tick: 30 } }]],
  ['a second, later mark and no batch', [{ mark: {} }, { mark: { tick: 30 } }]],
  ['a bed at the next tick in a batch of no ticks, and a mark that names it', [{ batch: { loads: drivenTicks(1).loads } }, { mark: {} }]],
]) {
  test(`${what}: FORFEIT 0`, { timeout: 60000 }, async () => {
    const r = await play(what, { sends });
    assert.ok(r.answers.includes('receipt of 139 bytes'), 'precondition: both seats receipt the first mark');
    if (sends.at(-1).mark.tick) assert.match(r.answers.at(-1), /holds this run's inputs only before/);   // a later mark over nothing is refused
    walkedAway(r);
  });
}

test('a run with ticks is judged by its ticks, driven or not', { timeout: 110000 }, async () => {
  for (const [what, batch] of [['driven', drivenTicks(30)], ['no key pressed', idleTicks(30)]]) {
    const r = await play(what, { sends: [{ batch }, { mark: { tick: 30 } }] });
    assert.equal(r.answers.at(-1), 'receipt of 139 bytes', 'precondition: both seats receipt the mark');
    assert.deepEqual(r.results, [['FAILED/0'], ['FAILED/0']], r.why);
  }
});

test('a mark over a batch no seat holds', { timeout: 110000 }, async () => {
  const junk = rand(200); junk[0] = 9;
  for (const [what, sends] of [['never sent', [{ mark: { over: rand(32) } }]], ['does not decode', [{ bytes: junk }, { mark: { over: rand(32) } }]]]) {
    const r = await play(what, { sends });
    walkedAway(r);
  }
});
