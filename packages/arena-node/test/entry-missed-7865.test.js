// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7865: seats that were away when an entry was handed on and are back while entry is open take it, and the winner is paid.
// The round: entry-missed-fixture.js. One look alone: entry-missed-look-7865.test.js. Back after the close: entry-missed-late-7865.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, inTime, paid } from './entry-missed-fixture.js';

test('#7865 three of seven seats were away at the hand-on, back before the close: seven DELIVERED, one settlement, the winner paid', { timeout: 170000 }, async () => {
  const r = await run({ away: 3 });
  inTime(r, 3);
  assert.deepEqual(r.got, [true, true, true]);
  paid(r);
});
test('#7865 two of seven away, back before the close: the winner is paid', { timeout: 170000 }, async () => { const r = await run({ away: 2 }); inTime(r, 2); paid(r); });
