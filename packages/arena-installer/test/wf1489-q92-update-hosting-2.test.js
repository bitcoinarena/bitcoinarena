// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92-update-hosting-2: the installer's first-bond minimum (install-minimum.js) is the LARGEST of the two seats asked, and only
// answers naming a band other than CALM count - so ONE seat (role b) that answers band 'PRESSURE' with any safe integer sets the minimum
// bond of every new node, while the honest seat says the network is CALM. The wizard (POST /api/bond/post) refuses any bond below it and the
// owner page's firstBond bonds exactly that amount. Safe behaviour: one seat alone cannot move the minimum above what the other seat says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMinimum } from '../src/install-minimum.js';
import { BOND_MIN_SATS } from '../src/bond.js';
import { bondMinimumOf } from '../src/wizard.js';

test('one seat claiming capacity pressure does not set every new node\'s minimum bond alone', async () => {
  const answers = {
    'https://honest.example': { network: { installMinimumBondSats: Number(BOND_MIN_SATS), band: 'CALM' } },
    'https://evil.example': { network: { installMinimumBondSats: 2_000_000_000_000_000, band: 'PRESSURE' } },   // 20 million BTC
  };
  const fetcher = async (u) => { const seat = Object.keys(answers).find((s) => u.startsWith(s)); return { status: 200, json: async () => answers[seat] }; };
  const m = await installMinimum({ seats: ['https://honest.example', 'https://evil.example'], fetcher });
  const minimum = bondMinimumOf({ bondMinimum: { sats: m.sats } });
  assert.ok(minimum <= 21_000_000 * 1e8, `minimum bond of a new node: ${minimum} sat (${m.why})`);
  assert.equal(minimum, Number(BOND_MIN_SATS), `the honest seat says CALM: the floor, got ${minimum} (${m.why})`);
});
