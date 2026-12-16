// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4780 (wf20 c2-page-attest-2): the hosted Up or Down client's agreedOutcome counted only the seats that NAMED an outcome. At
// the window's end the six honest seats still answer GET /outcome { state: 'OPEN' } (no outcome until the drawn attestors have signed),
// and one hostile seat answers { outcome: 1, label: 'Down' } at once: the first poll took it as "Attested: Down (as 1 of the round's
// nodes hold it)", showed "You lose" / "You win", stopped polling and sent the player back. Safe: one seat of 7 is no agreement - an
// outcome is shown only once more than half of the round's seats (every seat asked, silent ones included) name it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const ROOT = new URL('../../../', import.meta.url).pathname;
function sandbox() {
  const W = {};
  for (const f of ['tools/hosted-games/hosted.js', 'tools/hosted-games/updown.js']) runInNewContext(readFileSync(join(ROOT, f), 'utf8'), { window: W, URL, TextEncoder, globalThis: W });
  return W;
}

test('#4780 one hostile seat of 7 does not decide the outcome the hosted Up/Down client shows', () => {
  const U = sandbox().ARENA_UPDOWN;
  const open = { round: 'ab'.repeat(32), state: 'OPEN' };
  const answers = [{ round: 'ab'.repeat(32), state: 'ATTESTED', outcome: 1, label: 'Down' }, open, open, open, open, open, open];
  assert.equal(U.agreedOutcome(answers), null, 'one seat of seven named an outcome: nothing is agreed yet');
  assert.equal(U.agreedOutcome(answers, 7), null);
  // three of seven honest seats silent (null) and one hostile: still no agreement
  assert.equal(U.agreedOutcome([{ outcome: 0, label: 'Up' }, null, null, null, open, open, open]), null);
  // a short answer list counts against the committee size it was given
  assert.equal(U.agreedOutcome([{ outcome: 1, label: 'Down' }], 7), null);
  assert.equal(U.agreedOutcome([{ outcome: 1 }, { outcome: 1 }, { outcome: 1 }, open, open, open, open]), null, '3 of 7 is no majority');
  // more than half of the whole committee: shown
  const down = { state: 'ATTESTED', outcome: 1, label: 'Down' };
  assert.deepEqual({ ...U.agreedOutcome([down, down, down, down, open, null, { outcome: 0, label: 'Up' }]) }, { outcome: 1, label: 'Down', seats: 4 });
  // the #3981 cases, counted against the round's seats: 3 of 5 shows, 2 of 4 (one silent) does not, a tie never
  assert.deepEqual({ ...U.agreedOutcome([{ outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 1, label: 'Down' }, null]) }, { outcome: 0, label: 'Up', seats: 3 });
  assert.equal(U.agreedOutcome([{ outcome: 0, label: 'Up' }, { outcome: 0, label: 'Up' }, { outcome: 1, label: 'Down' }, null]), null);
  assert.equal(U.agreedOutcome([{ outcome: 0 }, { outcome: 1 }]), null);
  // a one-seat committee: its one seat
  assert.deepEqual({ ...U.agreedOutcome([down], 1) }, { outcome: 1, label: 'Down', seats: 1 });
});

test('#4780 the poll hands agreedOutcome the round\'s seat count', () => {
  const src = readFileSync(join(ROOT, 'tools/hosted-games/updown.js'), 'utf8');
  assert.ok(/agreedOutcome\(answers, A\.seats\.length\)/.test(src), 'the poll counts against the round\'s seats');
});
