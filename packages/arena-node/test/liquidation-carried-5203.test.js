// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5203: tools/liquidation-regtest.mjs checked the carried outputs as `!!paidTxid` and read the slash carries (served().carried), not the
// liquidation's (served().liquidation.carried). Since #4957 a carried output with nothing to pay is paidTxid null, paidNothing true.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { liquidationCarried, carriedIndexes, carriedVerdict } from '../tools/liquidation-carried.mjs';

test('kanban #5203: an output with nothing to pay counts as carried; an unpaid one does not; one owing claims cannot be "nothing"', () => {
  assert.equal(carriedVerdict({ escrow: 'aa'.repeat(32), index: 1, claimedMsat: '1000', claims: [], paidTxid: null, paidNothing: true }).ok, true);
  assert.match(carriedVerdict({ escrow: 'aa'.repeat(32), index: 1, claimedMsat: '1000', claims: [], paidTxid: null, paidNothing: true }).line, /nothing to pay/);
  assert.equal(carriedVerdict({ escrow: 'aa'.repeat(32), index: 0, claimedMsat: '5000', claims: [{ msat: '4000' }], paidTxid: 'bb'.repeat(32) }).ok, true);
  assert.equal(carriedVerdict({ escrow: 'aa'.repeat(32), index: 0, claimedMsat: '5000', claims: [{ msat: '4000' }], paidTxid: null }).ok, false);
  assert.equal(carriedVerdict({ escrow: 'aa'.repeat(32), index: 0, claimedMsat: '3000', claims: [{ msat: '4000' }], paidTxid: 'bb'.repeat(32) }).ok, false);
  assert.equal(carriedVerdict({ escrow: 'aa'.repeat(32), index: 0, claimedMsat: '5000', claims: [{ msat: '4000' }], paidTxid: null, paidNothing: true }).ok, false);
});

test('kanban #5203: the carried rows are the liquidation\'s, each once, and the outputs handed to carriers are named', () => {
  const row = (escrow, index) => ({ escrow, index, claimedMsat: '1', claims: [], paidNothing: true });
  const served = [{ carried: [row('slash', 0)], liquidation: { carried: [row('e1', 0), row('e1', 2)] } }, { liquidation: { carried: [row('e1', 0)] } }, null];
  assert.deepEqual(liquidationCarried(served).map((c) => `${c.escrow}:${c.index}`), ['e1:0', 'e1:2']);
  assert.deepEqual(carriedIndexes({ outputs: [{ pays: 'claims_carrier' }, { pays: 'change' }, { pays: 'reserves' }] }), [0, 2]);
});

test('kanban #5203: liquidation-regtest.mjs checks the liquidation\'s carried outputs with this verdict', () => {
  const src = readFileSync(new URL('../tools/liquidation-regtest.mjs', import.meta.url), 'utf8');
  assert.match(src, /liquidationCarried\(\[\.\.\.seats\.values\(\)\]\.map\(\(x\) => x\.run\.served\(ga\.start\)\)\)/);
  assert.match(src, /carriedVerdict\(c, 'A'\)/);
  assert.doesNotMatch(src, /say\(!!c\.paidTxid &&/);
});
