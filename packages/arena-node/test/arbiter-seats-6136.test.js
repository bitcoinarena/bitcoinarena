// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6136: one or two dishonest seats of seven cannot change what the arbitration service pays, whatever they answer about the round's entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rows, service, pooled, dishonest, honest, madeUp } from './arbiter-seats-service.js';

/** The ways a seat can answer GET /audit-run falsely: none of them changes what is paid, or holds it up. */
const FORMS = {
  'the winner left out': { rows: (r) => r.filter((x) => x !== rows.A) },
  'a losing entry left out': { rows: (r) => r.filter((x) => x !== rows.B) },
  'a losing entry listed twice': { rows: (r) => [...r, rows.B] },
  'a made-up entry of the loser': { rows: (r) => [...r, madeUp(rows.B, 1)] },
  'a made-up entry of the winner': { rows: (r) => [...r, madeUp(rows.A, 2)] },
  'every entry left out': { rows: () => [] },
  'a made-up entry of a stranger, signed by two': { rows: (r) => [...r, rows.stranger] },
  'entries of the wrong type': { rows: (r) => r.map((x) => ({ ...x, results: ['zz'] })) },
  'entry bytes that are no entry': { rows: (r) => r.map((x) => ({ ...x, entry: '00' })) },
  'no JSON': { audit: [200, '{'] },
  'no answer': { audit: [503, ''] },
  'a slow answer': { audit: null },
};

test('the honest round: the winner is paid what the false run took, and 1 to 3 silent seats change nothing', { concurrency: true, timeout: 120000 }, async (t) => {
  const want = await honest();
  assert.deepEqual(want.paid, { A: 190000 }, want.why);
  for (const f of [1, 2, 3]) await t.test(`${f} silent`, async () => {
    const got = await pooled(() => service(dishonest(f, { audit: [503, ''] })));
    assert.deepEqual(got, want);
  });
});

// two tests, one after the other: each form waits for a place in `pooled` on its own clock, and 24 at once ran out of it on a slow machine
for (const [f, title] of [[1, 'one dishonest seat of seven: the honest amounts'], [2, 'two dishonest seats of seven: the honest amounts']]) {
  test(title, { concurrency: true, timeout: 120000 }, async (t) => {
    const want = await honest();
    await Promise.all(Object.entries(FORMS).map(([form, lie]) => t.test(`${f}: ${form}`, async () => {
      const got = await pooled(() => service(dishonest(f, lie)));
      t.diagnostic(`${f} dishonest, ${form}: ${got.paid ? JSON.stringify(got.paid) : 'waits'}`);
      assert.deepEqual(got, want);
    })));
  });
}
