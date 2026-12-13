// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4696 (wf1489 a20 c1-longrun-attest-1): one seat that lists rounds of the market and answers GET /round with bytes that are no contract
// puts a 'contract not believed' line in the attestor's --log every CONTRACT_RETRY_MS (30 s) for each listed round, for as long as
// it lists them (gap in #4154: the same seat's same refusal of the same round is logged again and again).
// SAFE BEHAVIOUR: one seat's same answer about one round is logged once (as #4154 does for POST /outcome refusals).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
import { statSync } from 'node:fs';
import { market, freePort, setup, daemon, sleep } from './wf1489-q90-longrun-attest-helpers.js';

test('a seat serving a junk contract for its listed rounds gets one log line per round, not one every 30 s', { timeout: 120000 }, async () => {
  const v1 = market();
  const closeMs = BigInt(Date.now()) - 20000n;
  const dir = setup(closeMs);
  const n = 64;
  const ids = Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(2, '0').repeat(32));
  let roundAsks = 0;
  const liar = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/games') return json({ games: [v1] });
    if (url.pathname === '/rounds') return json({ rounds: ids.map((id) => ({ id, game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) })) });
    if (url.pathname === '/round') { roundAsks++; res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(Buffer.from('junk, no contract')); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => liar.listen(0, '127.0.0.1', r));
  const seat = `http://127.0.0.1:${liar.address().port}`;
  const log = join(dir, 'attestor.jsonl');
  const d = await daemon({ dir, seats: [seat], log, port: await freePort() });
  try {
    await sleep(70000);
  } finally { d.child.kill('SIGKILL'); liar.close(); }
  const lines = d.lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const refused = lines.filter((l) => l.step === 'contract not believed');
  const per = new Map();
  for (const l of refused) per.set(`${l.round}|${l.seat}`, (per.get(`${l.round}|${l.seat}`) || 0) + 1);
  const worst = Math.max(0, ...per.values());
  console.log(`GET /round asks: ${roundAsks}; 'contract not believed' lines: ${refused.length} for ${per.size} round(s); most for one round: ${worst}; log ${statSync(log).size} bytes in 70 s`);
  assert.ok(per.size > 0, 'the junk contracts were asked for');
  assert.ok(worst <= 1, `one seat's same junk contract of one round was logged ${worst} times in 70 s (every 30 s, for as long as it lists the round)`);
});
