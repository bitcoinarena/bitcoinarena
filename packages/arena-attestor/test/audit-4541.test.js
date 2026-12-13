// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c0-longrun-attest 1 (gap in #4154): the #4154 fix logs a seat's REFUSAL of a round once per distinct answer ('post refused'),
// but a seat that cuts the connection on every POST /outcome (or holds it past the 8 s timeout) lands in the catch branch, which logs
// { step: 'post failed' } on EVERY tick for EVERY round it lists, until the 2 h prune - the same unbounded --log growth #4154 closed.
// Safe behaviour: one seat's failure on one round is logged once (or rate-limited), as its refusal and its 404 are.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { market, setup, daemon, freePort, sleep } from './wf1489-q90-longrun-attest-helpers.js';

test('one seat cutting every POST /outcome: the attestor logs its failure on a round once, not every tick', { timeout: 90000 }, async () => {
  const closeMs = BigInt(Date.now()) - 20000n;
  const dir = setup(closeMs);
  const v1 = market();
  const ids = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
  const seat = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/games') return json({ games: [v1] });
    if (url.pathname === '/rounds') return json({ rounds: ids.map((id) => ({ id, game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) })) });
    if (url.pathname === '/outcome' && req.method === 'POST') { req.socket.destroy(); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => seat.listen(0, '127.0.0.1', r));
  const log = join(dir, 'attestor.jsonl');
  const d = await daemon({ dir, seats: [`http://127.0.0.1:${seat.address().port}`], log, port: await freePort() });
  try {
    await sleep(22000);
    const failed = d.lines.filter((l) => l.includes('"post failed"'));
    const perRound = new Map();
    for (const l of failed) { const r = JSON.parse(l).round; perRound.set(r, (perRound.get(r) || 0) + 1); }
    const most = Math.max(0, ...perRound.values());
    const bytes = failed.reduce((a, l) => a + l.length + 1, 0);
    const perDay = (bytes / 22) * 86400;
    console.log(`  in 22 s: ${failed.length} 'post failed' lines over ${perRound.size} rounds (at most ${most} for one round), log ${statSync(log).size} bytes; ~${(perDay / 1048576).toFixed(0)} MiB/day from one seat`);
    assert.ok(perRound.size > 0, `no post was tried:\n${d.lines.slice(-8).join('\n')}`);
    assert.ok(most <= 1, `one seat's cut connection on one round was logged ${most} times in 22 s (each tick): ~${(perDay / 1048576).toFixed(0)} MiB/day of log from one seat, unbounded (gap in #4154)`);
  } finally { d.child.kill(); seat.close(); seat.closeAllConnections?.(); }
});
