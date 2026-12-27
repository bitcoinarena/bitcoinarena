// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6988: a provider's claim dated more than two hours ahead is refused (it would stay the newest for good), and nothing said so. Over server.js's own gatherLiquidity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world, E, ATMS, tipOf, ALL } from './liquidity-guardians-fixture.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

test('#6988 a claim refused for a clock over two hours ahead is said, naming the provider; its list goes without it', async () => {
  const w = world(), offer = w.offer;
  w.offer = (p, atMs, free) => offer(p, p === 0 ? Date.now() + 3 * 3600000 : ATMS, free);
  w.tip = tipOf(E);
  await w.pass(ALL);
  const name = w.seats[0].hex.slice(0, 8);
  for (const s of w.seats) assert.ok(s.said.some((x) => x.startsWith(`claim refused: ${name} `) && /more than two hours ahead/.test(x)), `guardian ${s.i} said nothing: ${s.said.join(' | ')}`);
  assert.deepEqual(ALL.map(w.signed), ALL.map(() => '- 800000'));
  const right = world(); right.tip = tipOf(E); await right.pass(ALL);
  assert.ok(right.seats.every((s) => !s.said.some((x) => x.startsWith('claim refused'))), 'a claim of the right time is not named');
});
