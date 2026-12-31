// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (owner playtest 2026-12-16: open Orange Pill Run, go back to the lobby -> a modal "Your game node did not answer", "Asking the
// round's game nodes one by one, in the order the draw gave them ..."; "Das muss weg oder nur nach unten in die Status bar"): a player who comes
// back to the lobby left that round's game. The lobby's load (and its back-forward cache) no longer sends him on to the round's next game node
// with a window: the round's pending handoff is dropped, its record marked as come back, and nothing is drawn. Entering again is a tap on its tile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const RID = 'ab'.repeat(32), HOSTER = 'cd'.repeat(32);

const run = async ({ pending = true, record = { round: RID, sent: [{ node: HOSTER }] } } = {}) => {
  const a = PAGE.indexOf('      const letGoRecords = async');   // with the look for the other rounds (kanban #6550), which finds none here
  const b = PAGE.indexOf('      window.ARENA_HOSTED_MOVE_ON = moveOn;', a);
  assert.ok(a > 0 && b > a, 'moveOn in the page');
  const calls = { handoff: [], card: [], notice: [], done: [], remembered: [] };
  const C = {
    handoffPendingOf: () => (pending ? { handoff: { round: RID, hoster: HOSTER, entry: 'ef'.repeat(32), game: '12'.repeat(32), committee: [] }, clients: [], failed: [] } : null),
    handoffRecordOf: () => record,
    handoffPendingDone: (_t, r) => calls.done.push(r),
    handoffRemember: (_s, r) => calls.remembered.push(r),
  };
  const window = { ARENA_HANDOFF: async (o) => { calls.handoff.push(o); return { ok: true }; } };
  const ctx = { C, window, tab: () => ({}), store: () => ({}), rebuilt: async () => null, offered: null, offerOf: () => null /* kanban #7119: nothing here to offer */, letGoOthers() {}, letGo: async (p, r) => { C.handoffPendingDone(null, p.handoff.round); C.handoffRemember(null, { ...r, returned: Date.now() }); } /* kanban #6083: once his move is open - its own test */, card: (...x) => calls.card.push(x), notice: async (x) => { calls.notice.push(x); return { go: true }; },
    console: { log() {}, warn() {}, error() {} }, Date, Set, String, Promise };
  vm.runInNewContext('let movingOn = false;\n' + PAGE.slice(a, b) + '\nwindow.go = moveOn;', ctx);
  await window.go();
  return { calls, window };
};

test('#5121 back in the lobby from a game: no window, no way on to a next game node; the round is let go', async () => {
  const { calls, window } = await run();
  assert.equal(calls.handoff.length, 0, 'no handoff (the "Your game node did not answer" card and its notice come from it)');
  assert.equal(calls.card.length, 0);
  assert.equal(calls.notice.length, 0);
  assert.deepEqual(calls.done, [RID], 'its pending handoff dropped');
  assert.equal(calls.remembered.length, 1);
  assert.ok(calls.remembered[0].returned > 0, 'its record marked as come back (a later load does not rebuild it)');
  assert.equal(window.ARENA_HANDOFF_LEFT.round, RID);
});

test('#5121 nothing pending: nothing done', async () => {
  const { calls } = await run({ pending: false });
  assert.equal(calls.handoff.length + calls.card.length + calls.done.length, 0);
});
