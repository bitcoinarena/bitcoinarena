// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q90 (long-running state): ONE SEAT'S REFUSALS GROW EVERY FIXED ATTESTOR'S LOG WITHOUT BOUND.
// handleRound posts the attestation every 5 s tick to each seat that has not taken it, and logs every refusal as one line
// ({step:'post refused', why: the seat's own answer text, 200 chars}) appended to --log and stdout. A seat of --seats that lists
// its share of rounds of the market (32 unverified rounds, 256 words) and answers every POST /outcome with a 500 is asked again
// each tick for each round until the round is pruned (2 h after its close), each time one more log line: N rounds x 1 line / 5 s,
// day after day. The safe daemon logs a seat's refusal of one round once (or rate-limited), as it does a 404 (NO_ROUND_RETRY_MS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { market, setup, liarSeat, daemon, freePort, sleep } from './wf1489-q90-longrun-attest-helpers.js';

test('one seat refusing every POST /outcome: the attestor logs its refusal of a round once, not every tick', { timeout: 90000 }, async () => {
  const closeMs = BigInt(Date.now()) - 20000n;
  const dir = setup(closeMs);
  const v1 = market();
  const seat = await liarSeat({ v1, closeMs, n: 32 });
  const log = join(dir, 'attestor.jsonl');
  const d = await daemon({ dir, seats: [seat.url], log, port: await freePort() });
  try {
    await sleep(22000);
    const refused = d.lines.filter((l) => l.includes('"post refused"'));
    const perRound = new Map();
    for (const l of refused) { const r = JSON.parse(l).round; perRound.set(r, (perRound.get(r) || 0) + 1); }
    const most = Math.max(0, ...perRound.values());
    const bytes = statSync(log).size;
    const refusedBytes = refused.reduce((a, l) => a + l.length + 1, 0);
    const perDay = (refusedBytes / 22) * 86400;
    console.log(`  in 22 s: ${refused.length} 'post refused' lines over ${perRound.size} rounds (at most ${most} for one round), log ${bytes} bytes;`
      + ` at this rate ~${(perDay / 1048576).toFixed(0)} MiB of refusal lines a day from one seat`);
    assert.ok(perRound.size > 0, `no word was posted at all:\n${d.lines.slice(-8).join('\n')}`);
    // SAFE: one seat's refusal of one round is a line, not a line every 5 s for two hours
    assert.ok(most <= 1, `one seat's 500 for one round was logged ${most} times in 22 s (each tick): ~${(perDay / 1048576).toFixed(0)} MiB/day of log from one seat, unbounded`);
  } finally { d.child.kill(); seat.liar.close(); }
});
