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

test('the finality watch outlives what fails', { concurrency: 4 }, async (t) => {
  const cases = [];
  const check = (name, holds) => cases.push(t.test(name, { timeout: 120000 }, async () => holds(await run(name))));

  // `replays`, over both seats: a close that failed after them does not run them again
  for (const [name, replays] of [['close: its first read', 2], ['close: its last read', 2], ['close: the replays', 4], ['close: the watch\'s own start', 4],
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
  check('a first close that fails every time', ({ exit, passes, tries, said }) => {
    assert.deepEqual({ exit, said }, { exit: 0, said: 1 });
    assert.ok(tries >= 5 && tries <= passes + 1, `${tries} closes in ${passes} passes`);
  });
  check('a shutdown inside a pass', (got) => assert.deepEqual(got, { exit: 0, passesAfter: 0, reads: 0, said: 0 }));
  await Promise.all(cases);
});
