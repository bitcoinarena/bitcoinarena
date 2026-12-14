// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit faucet r3 (a9-3-1): A SCREENSHOT SENT AGAIN COSTS NO BYTES, SO NOTHING BOUNDS SHOT_UPLOADS, AND EVERY UPLOAD SCANS ALL OF IT PER NETWORK.
// POST /feedback/screenshot keeps a { ip, atMs, bytes } row in SHOT_UPLOADS for each upload of the day; an image already held is kept with
// bytes 0 (faucet.mjs:1157), so the #2814 per-network byte share and the day's bytes never trip for it - only the per-/64 count of 10 does. One
// stranger with one IPv6 /48 (65,536 /64s) re-sends one tiny PNG 10 times from each /64: about 655,000 rows a day, all kept, all written to the
// day-limits file and read back at every restart (#2284). Each later upload from any /64 under its 10 runs, on the faucet's one thread,
// `for (const net of ipNetsOf(ip)) SHOT_UPLOADS.filter((x) => ipNetsOf(x.ip).includes(net))` (faucet.mjs:1126): two full passes that rebuild
// every row's networks. That holds the thread that pays the players' welcomes and the mainnet bounties for about a second per request.
// Safe: zero-byte re-uploads are bounded too, and one upload does not hold the faucet's thread for long.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1e6b5a00000000049454e44ae426082', 'hex');
const hex4 = (n) => n.toString(16).padStart(4, '0');

async function startFaucet(dir, port) {
  const faucet = spawn(process.execPath, [fileURLToPath(new URL('../tools/faucet.mjs', import.meta.url))], { stdio: 'ignore',
    env: { ...process.env, FAUCET_PORT: String(port), FAUCET_FEEDBACK_DB: join(dir, 'feedback.db'), FAUCET_BOOK: join(dir, 'book.json'),
      FAUCET_DAY_LIMITS: join(dir, 'day-limits.jsonl'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_SHOT_FREE_FLOOR_BYTES: '0' } });
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i++) { try { await fetch(`${origin}/feedback/paid-log`); return { faucet, origin }; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  faucet.kill(); throw new Error('faucet did not start');
}
const shot = async (origin, ip) => (await fetch(`${origin}/feedback/screenshot`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-forwarded-for': ip }, body: PNG })).status;

test('audit-faucet-a9-3-1: zero-byte screenshot re-uploads are bounded and one upload does not hold the faucet thread', async () => {
  // PART 1, the real door: 40 /64s of one /48 each send the same PNG 10 times - none is refused by the network share (#2814), because each counts 0 bytes
  const dir1 = mkdtempSync(join(tmpdir(), 'audit-faucet-a9-3-1a-'));
  const a = await startFaucet(dir1, 20000 + Math.floor(Math.random() * 4000));
  let accepted = 0;
  try {
    for (let s = 0; s < 40; s++) for (let i = 0; i < 10; i++) if (await shot(a.origin, `2001:db8:aaaa:${hex4(s)}::${i + 1}`) === 200) accepted++;
  } finally { a.faucet.kill(); }
  // PART 2, the same rows a day later in the attack (one /48, 30,000 of its /64s x 10): written to the day-limits file as the faucet writes them,
  // read back at start (#2284)
  const dir2 = mkdtempSync(join(tmpdir(), 'audit-faucet-a9-3-1b-'));
  const now = Date.now(), lines = [];
  for (let s = 0; s < 30000; s++) { const ip = `2001:0db8:bbbb:${hex4(s)}::/64`; for (let i = 0; i < 10; i++) lines.push(JSON.stringify({ k: 'shot', ip, bytes: 0, atMs: now - 1000 })); }
  writeFileSync(join(dir2, 'day-limits.jsonl'), `${lines.join('\n')}\n`);
  const b = await startFaucet(dir2, 24000 + Math.floor(Math.random() * 4000));
  try {
    await shot(b.origin, '198.51.100.9');   // warm-up
    const t0 = performance.now();
    const up = shot(b.origin, '2001:db8:cccc:1::1');   // an honest reporter's screenshot, another network
    await new Promise((r) => setTimeout(r, 5));
    const tp = performance.now(); await fetch(`${b.origin}/feedback/paid-log`); const pingMs = performance.now() - tp;   // any other door meanwhile
    const status = await up; const upMs = performance.now() - t0;
    const t1 = performance.now(); for (let i = 0; i < 5; i++) await shot(b.origin, `2001:db8:dddd:${i}::1`); const fiveMs = performance.now() - t1;
    console.log(`  MEASURED a9-3-1: part 1: ${accepted}/400 zero-byte re-uploads from one /48 accepted; part 2 (300,000 rows): one upload ${upMs.toFixed(0)} ms (status ${status}), a GET /feedback/paid-log behind it ${pingMs.toFixed(0)} ms, five uploads ${fiveMs.toFixed(0)} ms`);
    assert.ok(accepted < 400, `one /48's zero-byte re-uploads of one image are not bounded by its network share (accepted ${accepted} of 400)`);
    assert.ok(upMs < 250 && pingMs < 250, `one screenshot upload holds the faucet's thread for ${upMs.toFixed(0)} ms (another door waited ${pingMs.toFixed(0)} ms)`);
  } finally { b.faucet.kill(); }
});
