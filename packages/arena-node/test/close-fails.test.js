// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED CLOSE IS RUN AGAIN (kanban #6116). Measured before: the first close of a round threw "database is locked" once, nothing closed it again
// and its winner was not paid. watch-fails.test.js has the passes that fail.
import assert from 'node:assert/strict';
import { eachInItsProcess } from './watch-fails-run.js';

eachInItsProcess('a round outlives a close that fails', (check) => {
  // `replays`, over both seats: a close that failed after them does not run them again
  for (const [name, replays] of [['close: its first read', 2], ['close: its last read', 2], ['close: the look for its game', 2], ['close: the replays', 4], ['close: the watch\'s own start', 4],
    ['close: who is in the round', 2]])
    check(name, (got) => assert.deepEqual(got, { exit: 0, threw: 2, replays, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, ownResults: [[1, 1], [1, 1]] }));

  check('who is in the round, never learned', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));

  // from 100 ms, doubling: at 0, 0.1, 0.3, 0.7 and 1.5 s, each a longer wait and so a line
  check('a first close that fails every time', ({ exit, tries, said, paid }) => {
    assert.deepEqual({ exit, said, paid }, { exit: 0, said: tries, paid: true });
    assert.ok(tries >= 4 && tries <= 6, `${tries} closes in 2.5 s`);
  });
  check('a close that fails for three seconds', ({ tries, said, ...got }) => {
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1 });
    assert.equal(said, tries);
    assert.ok(tries >= 8 && tries <= 12, `${tries} closes at two seats in 3 s`);
  });
  // two seats: waits of 0.1, 0.2 and 0.4 s are said once each, and the round is left after 2 s
  for (const place of ['before its watch', 'in its watch']) {
    check(`a close that fails for good, ${place}`, ({ tries, ...got }) => {
      assert.deepEqual(got, { exit: 0, after: 0, said: 6, left: 2 });
      assert.ok(tries >= 10 && tries <= 18, `${tries} closes`);
    });
    check(`the hour's closes are used up, ${place}`, (got) => assert.deepEqual(got, { exit: 0, tries: 8 }));
  }
  check('another close comes before the one that waits', (got) => assert.deepEqual(got, { exit: 0, failed: 2, replays: 4 }));
  check('a shutdown while a close waits to run again', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));
});
