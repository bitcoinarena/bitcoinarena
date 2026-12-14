// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3958 (audit h2h-a9-3-1): A KEPT HIDDEN MOVE IS REVEALED AFTER A RELOAD, WHATEVER result() SAYS. The page's only reveal was the timer
// set at the tap; a reloaded tab left it to the game client, which reveals only on a result naming both players. The page now re-arms, when a
// head-to-head game opens, the reveal of each move this tab hid whose close is ahead or at most a minute behind - once a round.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE = new URL('../../../src/arena-ui/index.html', import.meta.url);
const HTML = readFileSync(PAGE, 'utf8');
const from = HTML.indexOf('      const H2H_REARM_AFTER_CLOSE_MS = 60000;\n      const rearmHiddenReveals = (g, now) => {');
assert.ok(from > 0, 'the page re-arms the reveals of kept hidden moves');
const SLICE = HTML.slice(from, HTML.indexOf('\n      };\n', from) + '\n      };\n'.length);

function rig(hidden, armed = new Set()) {
  const timers = [], revealed = [];
  const rearm = pageFunction(PAGE, ['revealArmed', 'setTimeout'], SLICE, 'return rearmHiddenReveals;')(
    armed, (f, ms) => { timers.push({ f, ms }); return timers.length; });
  const g = { hiddenAll: () => hidden, reveal: async (id) => { revealed.push(id); return { ok: true }; } };
  const run = async () => { for (const t of timers.splice(0)) t.f(); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  return { rearm, g, timers, revealed, run, armed };
}

test('kanban #3958: after a reload the page reveals a kept move at its close, and one closed moments ago at once', async () => {
  const now = 1_000_000;
  const r = rig([
    { roundIdHex: 'aa', entryCloseMs: now + 4000 },      // the reload came between the tap and the close
    { roundIdHex: 'bb', entryCloseMs: now - 2000 },      // ... or in the reveal window
    { roundIdHex: 'cc', entryCloseMs: now - 120000 },    // long over: not asked again
  ]);
  r.rearm(r.g, now);
  assert.deepEqual(r.timers.map((t) => t.ms), [4120, 0], 'the reveal is set at the close (+120 ms, as the tap\'s timer), at once once it passed');
  await r.run();
  assert.deepEqual(r.revealed, ['aa', 'bb']);
});

test('kanban #3958: a round whose reveal is already set (the tap\'s timer, an earlier open) is not set twice', async () => {
  const now = 1_000_000;
  const r = rig([{ roundIdHex: 'aa', entryCloseMs: now + 4000 }, { roundIdHex: 'bb', entryCloseMs: now + 4000 }], new Set(['aa']));
  r.rearm(r.g, now); r.rearm(r.g, now);
  await r.run();
  assert.deepEqual(r.revealed, ['bb']);
});

test('kanban #3958: a reveal that throws is caught (nothing is left unhandled)', async () => {
  const now = 1_000_000;
  const r = rig([{ roundIdHex: 'aa', entryCloseMs: now - 10 }, { roundIdHex: null, entryCloseMs: now }, { roundIdHex: 'dd', entryCloseMs: 'x' }]);
  r.g.reveal = () => { throw new Error('no seat answered'); };
  r.rearm(r.g, now);
  assert.equal(r.timers.length, 1, 'records without a round or a close are skipped');
  await r.run();
});
