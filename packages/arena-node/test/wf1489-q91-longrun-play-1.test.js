// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q91 longrun-play 1: A WARM RUN'S ID IS A COUNTER OF ITS KEPT THREAD, AND A FRESH KEPT THREAD COUNTS FROM 1 AGAIN.
//
// core-sandbox.js ends the warm ghost's kept thread when an ask misses its deadline (or dies of its heap, kanban #2121) and
// starts a fresh one on the next KEPT ask - "the open runs went with the old one: the ghosts open them again". The ghosts
// never open them again: each RunInProgress keeps the number core-driver.js `open` handed it (nextId++), and the fresh
// thread's core-driver counts from 1 again. A run opened after the restart gets the SAME id as a run opened before it, so
// the old RunInProgress steps (and on release drops) the NEW entry's truck.
//
// Safe behaviour: a warm run made before the kept thread was restarted never steps, pictures or drops a run opened after it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { RunInProgress } from '../src/replay.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { TRUCK } from '../../nextblock/plugin/nextblock.js';

const words = (t) => [65536, Math.sin(t / 240) > 0 ? 16384 : -16384, 0, 0, 0];
const slice = (from, to) => ({ from, ticks: Array.from({ length: to - from + 1 }, (_, i) => ({ tick: from + i, words: words(from + i) })),
  liquidations: [], loads: [], samples: [], tapes: [] });

test('a warm run made before the kept thread restarted never steps or drops a run opened after it', () => {
  const s = sandboxFor(TRUCK);
  // entry A: warm, stepped to tick 10 (kanban #7692: 301 ticks in one ask, twice what a seat asks, missed the 1 s deadline on GitHub)
  const a = new RunInProgress({ joinTick: 0 }, { core: TRUCK, seedWord: 1111 });
  assert.equal(a.ok, true, a.why);
  assert.equal(a.stepTo(slice(0, 10), 10).ok, true);

  // THE KEPT THREAD MISSES ONE DEADLINE (a busy seat; kanban #3556 allows KEPT_MISSES_MAX = 2) and is ended
  assert.throws(() => s.call('stepTo', { id: a.id, events: {}, from: 11, words: Array.from({ length: 200000 }, (_, i) => words(i)) }, 20),
    /did not stop within/);

  // entry B joins after it: its run is opened on the fresh kept thread
  const b = new RunInProgress({ joinTick: 0 }, { core: TRUCK, seedWord: 2222 });
  assert.equal(b.ok, true, b.why);
  assert.equal(b.stepTo(slice(0, 10), 10).ok, true);
  const bBefore = b.pose();
  console.log(`ids: A=${a.id} B=${b.id}`);

  // A's driver publishes on: A's warm run is asked for its next ticks
  const moved = a.stepTo(slice(11, 20), 20);
  console.log(`A stepTo after the restart: ${JSON.stringify(moved)}`);
  const bAfter = b.pose();
  assert.deepEqual(bAfter, bBefore, `entry A's inputs moved entry B's truck: B was ${JSON.stringify(bBefore)}, now ${JSON.stringify(bAfter)}`);

  // and A let go (its round closed, or room made) must not drop B's run
  a.release();
  const bNext = b.stepTo(slice(11, 20), 20);
  assert.equal(bNext.ok, true, `B's run was dropped by A's release: ${bNext.why}`);
});
