// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT wf20 f0-longrun-h2h-1 (kanban #4825): the node's head-to-head auditor (server.js h2hDue) looks only at rounds whose row in `rounds` was
// opened in the last hour (`WHERE opened_ms > now - 3600000`). A series round is written into the store up to 72 h ahead (a table grid 3 h,
// series-writer.js), so a short-window head-to-head round that this node has held for more than an hour when its PROVISIONALLY_FINAL comes is
// never drawn, never checked and never audited by anyone: the 60 s window can never be reached, every such round settles on the 600 s window.
//
// SAFE BEHAVIOUR: whether a round is due for an H2H audit depends on its own window (its PROVISIONALLY_FINAL to its close), not on how long ago
// this node stored its contract - a round stored 2 h before its window is looked at exactly like one stored 10 s before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { contractFor, presentDay, b32, wait } from './window-fixture.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { OBJECTION_WINDOW_H2H_REGTEST_MS } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: 600, startDeadlineTicks: 300 };

test('a short-window head-to-head round stored 2 h before its window is still looked at by this node\'s H2H auditor', async () => {
  let now = Date.now();
  const asked = new Set();
  const node = await serve(openStore(':memory:'), { plugins: [NEXTBLOCK, RPS], port: 0, funded: () => false, roundClock: () => now,
    audit: { everyMs: 0, h2hEveryMs: 40, setFor: (rid) => { asked.add(toHex(rid)); return null; }, seatsFor: () => [] } });
  try {
    const seats = [b32(0x51), b32(0x52)];   // not this node: it is no seat of these rounds, so it may audit them
    const base = { ...contractFor(seats, 0n), ...ROUND, minScore: 2, objectionWindowMs: OBJECTION_WINDOW_H2H_REGTEST_MS };
    // a round whose window starts in ~20 s (stored just before it) and one whose window starts 2 h on (a series round written ahead)
    const soon = presentDay(base, now + 20_000), later = presentDay(base, now + 2 * 3600_000);
    const ridSoon = toHex(node.round.open(soon)), ridLater = toHex(node.round.open(later));
    const startOf = (c) => Number(windowsOf(c).closeMs) - Number(c.objectionWindowMs);
    // inside the first round's window
    now = startOf(soon) + 1000;
    for (let i = 0; i < 30 && !asked.has(ridSoon); i++) await wait(50);
    // inside the second round's window: the same 1 s after its start - only the time since it was stored differs
    now = startOf(later) + 1000;
    for (let i = 0; i < 30 && !asked.has(ridLater); i++) await wait(50);
    console.log('  DUE:', JSON.stringify({ storedSecondsBefore: asked.has(ridSoon), storedTwoHoursBefore: asked.has(ridLater) }));
    assert.ok(asked.has(ridSoon), 'control: a round stored shortly before its window is looked at (its audit set asked for)');
    assert.ok(asked.has(ridLater), 'a round stored 2 h before its window is looked at too: it can be audited and reach its 60 s window');
  } finally { await node.close(); }
});
