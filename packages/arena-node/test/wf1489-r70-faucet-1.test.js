// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70-faucet-1: POST /opponent (faucet.mjs, public, unsigned door) adds every caller (its ipKey) to the row's `by` set with no
// bound. A stranger holding one IPv6 /48 (65,536 /64s - a free tunnel-broker allocation) re-posts the open rounds from each /64: every row
// keeps every caller, the faucet's memory grows with each new /64, and every GET /opponent (public too, and polled by the test opponent)
// walks all of them through opponentNet's regex - the faucet's one event loop (welcomes, refills, bounty claims) is held per GET.
// Safe behaviour: a row remembers a bounded number of callers, whatever the number of /64s that posted it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { opponentWant, opponentWants, OPPONENT_WANTS_MOST } from '../src/faucet.js';

const h4 = (n) => n.toString(16).padStart(4, '0');
// the caller key faucet.mjs passes: ipKey(ipOf(req)) of an IPv6 address - its /64
const callerOf = (i) => `2001:0db8:00ff:${h4(i & 0xffff)}::/64`;

test('r70-faucet-1: one /48 re-posting the open rounds from its /64s does not grow a row\'s callers without bound', () => {
  const wants = new Map();
  const rounds = Array.from({ length: OPPONENT_WANTS_MOST }, (_, r) => h4(r).repeat(16));
  const CALLERS = 4000;
  const t0 = Date.now();
  for (let i = 0; i < CALLERS; i++) for (const round of rounds) opponentWant(wants, round, t0, null, callerOf(i));
  let held = 0; for (const x of wants.values()) held += x.by.size;
  const g0 = performance.now(); const list = opponentWants(wants, t0); const getMs = performance.now() - g0;
  assert.equal(list.length, OPPONENT_WANTS_MOST);
  const most = Math.max(...[...wants.values()].map((x) => x.by.size));
  assert.ok(most <= 64,
    `one row keeps ${most} callers (${held} in all over ${wants.size} rows from one /48); one public GET /opponent walked them in ${getMs.toFixed(1)} ms`);
});
