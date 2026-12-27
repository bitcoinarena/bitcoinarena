// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A REFUND WAITS FOR THE OTHER SEATS' ANSWERS (kanban #7117, the critic's case): a loser asks three returned seats for his refund while the four that hold the
// outcome cannot be reached yet. A share signed then kept each of the three from the outcome for good: FINAL at four, VOID at three, never settled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { late7, untilTrue } from './late-outcome-fixture.js';
import { standing } from './lock-round-fixture.js';
import { toHex } from '../../arena-protocol/src/hash.js';

test('#7117 the loser asks the three returned seats for a refund while the others cannot be reached yet: "ask again", and once they can be, the market settles', { timeout: 165000 }, async () => {
  const w = await late7();
  try {
    await w.markets();
    const loser = w.played[1];
    const ask = (d, lock = '') => w.fetch(`http://127.0.0.1:${d.port}/forfeit-commit?round=${toHex(w.rid)}&entry=${toHex(loser.eid)}${lock}`, { method: 'POST' });
    for (const lock of ['', '&lock=fee']) for (const d of w.nodes.slice(4)) {
      const r = await ask(d, lock), why = await r.text();
      assert.equal(r.status, 503, why);
      assert.match(why, /^not yet: .* ask again/);
    }
    w.back();
    assert.ok(await untilTrue(async () => (await standing(w.a, w)).state === 'ACCEPTED', 40000), 'the market never settles: the winner gets no winnings');
    assert.deepEqual(await w.markets(), Array(7).fill('FINAL'));
    assert.equal((await w.port.status(loser.outpoint)).stored, null, 'the losing stake lock was not claimed');
  } finally { await w.close(); }
});
