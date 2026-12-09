// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE INFLATION ALARM CARRIES THE INFLATION SESSION'S CONSENSUS HEIGHT (kanban #4492, RULED comment 13863 point 1): the seat's reserve audit raised
// it at its own chain tip at the pass (1006 here), a height no signed session names; the stake-lock session audit now reports the first inflation
// session's consensus height (firstInflationHeight) and the alarm carries it. A tool that does not report it leaves the tip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReserveAlarms } from '../src/reserve-alarms.js';
import { createReserveAudit } from '../src/reserve-audit.js';

const FID = '4a'.repeat(32);
const auditWith = (extra) => {
  const alarms = createReserveAlarms({});
  const said = [];
  const audit = createReserveAudit({
    federations: async () => [{ federation: FID, dataDir: '/x' }],
    run: async () => ({ mode: 'session-audit', lastSession: 4, sessions: 5, cumulativeIssuedMsat: '3000000', cumulativeRedeemedMsat: '4000000',
      firstInflationSession: 3, unverified: [], signedPegOutTxids: [], ...extra }),
    load: () => null, save: () => {}, alarms, height: async () => 1006, say: (o) => said.push(o) });
  return { alarms, audit, said };
};

test('#4492 the inflation alarm is at the first inflation session\'s consensus height, not the seat\'s tip', async () => {
  const { alarms, audit } = auditWith({ firstInflationHeight: 1000 });
  await audit.pass();
  assert.deepEqual([alarms.of(FID).session, alarms.of(FID).height], [3, 1000]);
});

test('#4492 a stake-lock tool that reports no inflation height leaves the tip', async () => {
  const { alarms, audit } = auditWith({});
  await audit.pass();
  assert.equal(alarms.of(FID).height, 1006);
});
