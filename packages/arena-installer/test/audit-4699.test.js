// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4699 (wf1489 run #4535, collusion angle): the #4239 fix of install-minimum.js lets the network's bond target apply only when two seats answered
// and none said CALM, then the smaller one. Only two seats are asked (want = 2, first two that answer), and nothing bounds the number: two
// colluding seats on the reach list (below the 5-of-7 threshold) answer band PRESSURE with any safe integer and set every new node's minimum
// bond to it, while the other listed seats (never asked) say CALM. SAFE: two seats alone never set a minimum far beyond the floor
// (no more than 100 x the floor here), whatever they say.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMinimum } from '../src/install-minimum.js';

const answer = (sats, band) => ({ status: 200, json: async () => ({ network: { installMinimumBondSats: sats, band } }) });

test('two colluding seats do not set an unbounded minimum bond for every new install (way around #4239)', async () => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    if (url.startsWith('https://evil')) return answer(9e15, 'PRESSURE');   // two colluding seats
    return answer(50000, 'CALM');                                           // every honest seat
  };
  const seats = ['https://evil1/guardian-1', 'https://evil2/guardian-2', 'https://honest1/fed2-1', 'https://honest2/guardian-3', 'https://honest3/x'];
  const m = await installMinimum({ seats, fetcher });
  assert.ok(m.sats <= 100 * 50000, `the minimum bond every new node is held to: ${m.sats} sat (${m.why}); seats asked: ${asked.join(', ')}`);
});

test('a pressed target above the cap is held to the cap, said by name; one under it stands (kanban #4699)', async () => {
  const m = await installMinimum({ seats: ['https://a', 'https://b'], fetcher: async () => answer(9e15, 'PRESSURE') });
  assert.equal(m.sats, 100 * 50000);
  assert.match(m.why, /capped at 100 x the floor/);
  const ok = await installMinimum({ seats: ['https://a', 'https://b'], fetcher: async () => answer(260000, 'PRESSURE') });
  assert.equal(ok.sats, 260000);
});
