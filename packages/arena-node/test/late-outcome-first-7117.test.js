// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE OTHER SEATS ARE ASKED BEFORE A REFUND, NOT AFTER IT (kanban #7117): a seat back from its outage holds the market VOID until its first sweep, and a loser who
// asked for his refund in that moment had it signed - the seat then takes no outcome any more (ruling 19718 point 3), and three such seats cost the
// winner the winnings again. No sweep runs here in time: the refund's own door asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7 } from './late-outcome-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#7117 a loser who asks a returned seat for his refund first gets none: the seat asks the others, and holds the outcome', { timeout: 165000 }, async () => {
  process.env.ARENA_LATE_OUTCOME_SWEEP_MS = '99999';
  const w = await late7();
  try {
    assert.deepEqual((await w.markets()).slice(4), ['VOID', 'VOID', 'VOID']);
    w.back();
    const loser = w.played[1];
    const said = await Promise.all(w.nodes.slice(4).map(async (d) => { const r = await w.fetch(`http://127.0.0.1:${d.port}/forfeit-commit?round=${toHex(w.rid)}&entry=${toHex(loser.eid)}`, { method: 'POST' }); return r.status; }));
    assert.deepEqual(said, [409, 409, 409], 'a returned seat answered the refund before it asked the others');
    assert.deepEqual(await w.markets(), Array(7).fill('FINAL'));
  } finally { await w.close(); }
});
