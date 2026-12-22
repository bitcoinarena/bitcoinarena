// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FAILED CLOSE OR A FAILED STORE READ ENDS NO FINALITY WATCH (kanban #6116, #6124). Measured before: the first close of a round threw "database is
// locked" once and nothing closed it again; one read that threw inside a pass ended the watch, and the seat's process with it.
// Each case is a process of its own (watch-fails-child.js): a test runner's handler would hold the rejection that ends a seat.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./watch-fails-child.js', import.meta.url));
const run = (name) => new Promise((done) => {
  execFile(process.execPath, [CHILD, name], { timeout: 100000, maxBuffer: 1 << 26 }, (e, out, err) => {
    const line = out.split('\n').find((l) => l.startsWith('RESULT '));
    done({ exit: e ? e.code ?? e.signal : 0, ...(line ? JSON.parse(line.slice(7)) : { died: err.split('\n').filter((l) => /Error/.test(l)).slice(-1)[0] }) });
  });
});

test('the finality watch outlives what fails', { concurrency: 3 }, async (t) => {
  const cases = [];
  const check = (name, holds) => cases.push(t.test(name, { timeout: 120000 }, async () => holds(await run(name))));

  // `replays`, over both seats: a close that failed after them does not run them again
  for (const [name, replays] of [['close: its first read', 2], ['close: its last read', 2], ['close: the look for its game', 2], ['close: the replays', 4], ['close: the watch\'s own start', 4],
    ['close: who is in the round', 2]])
    check(name, (got) => assert.deepEqual(got, { exit: 0, threw: 2, replays, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, ownResults: [[1, 1], [1, 1]] }));

  for (const name of ['watchNoQuorum', 'decidedHere, the runs short of a quorum', 'notFinalYet', 'moved, on a round that is FINAL',
    'decidedHere, one run after the other', 'moved, before the close', 'postingShort', 'moved, after the peers were asked',
    'the hold of a run signed late', 'a quorum gathered in the pass that fails'])
    check(name, (got) => assert.deepEqual(got, { exit: 0, goesOn: true, paid: true, said: 1 }));

  check('the start of an entry\'s re-run watch', (got) => assert.deepEqual(got, { exit: 0, goesOn: true, asks: true, said: 1 }));
  check('who is in the round, never learned', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));
  // a pass every 200 ms: about ten in the two seconds each count takes
  check('a read that fails every time', ({ exit, quiet, failing, threw, said }) => {
    assert.deepEqual({ exit, said, closes: [quiet.closes, failing.closes] }, { exit: 0, said: 1, closes: [0, 0] });
    assert.ok(failing.passes >= 5 && failing.passes <= 11, `${failing.passes} passes, ${quiet.passes} before it failed`);
    assert.ok(threw >= failing.passes, 'each of them failed');
  });
  // five passes inside the window of 500 ms, then 200, 400, 800 and 800 ms apart; 30 at the pace of the window
  check('a read that fails every time, past the window', ({ exit, tries }) => {
    assert.equal(exit, 0);
    assert.ok(tries >= 6 && tries <= 14, `${tries} passes in 3 s`);
  });
  check('every place of a pass, one after the other', (got) =>
    assert.deepEqual(got, { exit: 0, state: 'ACCEPTED', settlements: 1, winnersPaid: 1, reached: [true, true, true] }));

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
  check('a shutdown while a close waits to run again', (got) => assert.deepEqual(got, { exit: 0, again: true, after: 0 }));
  check('a shutdown inside a pass', (got) => assert.deepEqual(got, { exit: 0, passesAfter: 0, reads: 0, said: 0 }));
  await Promise.all(cases);
});
