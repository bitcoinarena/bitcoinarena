// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7865, #1216: a seat that is back only after the entry close takes nothing. A file of its own: it lasts longer than the other two.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from './entry-missed-fixture.js';

// the close is 30 s before the start: 20 s before it is 10 s after the close, inside the grace in which the door itself still takes a hand-on
test('#7865 back only after the entry close: nothing is taken, though the door\'s grace is still open (#1216)', { timeout: 400000 }, async () => {
  const r = await run({ away: 3, backAtMs: -20000 });
  assert.equal(r.backs.length, 3);
  for (const x of r.backs) assert.ok(x.askedMs >= r.closeMs && !x.entry, `asked ${x.askedMs - r.closeMs} ms from the close, entry held: ${x.entry}`);
  assert.deepEqual(r.got, [false, false, false]);
  assert.equal(r.settlements, 0);
});
