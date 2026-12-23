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

  // at 0 and 0.1 s, and then a minute later: the next start is sooner
  check('a first close that fails every time', (got) => assert.deepEqual(got, { exit: 0, tries: 2, said: 2, paid: true }));
  check('a close that fails for three seconds', ({ tries, said, ...got }) => {
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1 });
    assert.equal(said, tries);
    assert.ok(tries >= 8 && tries <= 36, `${tries} closes at two seats in 3 s`);
  });
  // two seats, a close every 0.4 s: each is said, and the round is left after 2 s
  for (const place of ['before its watch', 'in its watch'])
    check(`a close that fails for good, ${place}`, ({ tries, said, ...got }) => {
      assert.deepEqual({ said, ...got }, { exit: 0, after: 0, said: tries - 2, left: 2 });
      assert.ok(tries >= 8 && tries <= 16, `${tries} closes`);
    });
  check('another close comes before the one that waits', (got) => assert.deepEqual(got, { exit: 0, failed: 2, replays: 4 }));
  for (const name of ['an honest round beside 43 that never close', 'an honest round whose passes are far apart'])
    check(name, ({ ms, broken, ...got }) => {
      assert.deepEqual(got, { exit: 0, before: 0, paid: true });
      assert.ok(ms < 4000, `paid ${ms} ms after its fault was over: a turn is 1 s`);
      assert.ok(broken.every((n) => n >= 43 && n <= 110), `${broken} closes of the 43`);
    });
  check('a second close beside the watch that stands', (got) => assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, goesOn: true, after: 0 }));
  check('a shutdown while a close waits to run again', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));
});
