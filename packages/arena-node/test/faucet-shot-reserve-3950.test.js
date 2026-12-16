// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3950 (audit faucet a9-2-1, gap in #2814): POST /feedback/screenshot keeps the day's last SHOT_NEW_NET_RESERVE_BYTES
// (default 20% of SHOT_DAY_BYTES) exclusively for networks that have sent no screenshot today (same pattern as #2827).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const KEY = 'k'.repeat(64);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

async function startFaucet(dir, extraEnv = {}) {
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], {
    env: {
      ...process.env,
      FAUCET_PORT: String(port),
      FAUCET_BOOK: join(dir, 'book.json'),
      FAUCET_PENDING: join(dir, 'pending.txt'),
      FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x',
      FAUCET_COOKIE: join(dir, 'none'),
      FAUCET_WORKER_KEY: KEY,
      FAUCET_FEEDBACK_DB: join(dir, 'fb.db'),
      FAUCET_FEEDBACK_SHOTS: join(dir, 'shots'),
      FAUCET_SHOT_FREE_FLOOR_BYTES: '0',
      ...extraEnv,
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try { await fetch(`http://127.0.0.1:${port}/player`); return { child, port }; } catch { await sleep(100); }
  }
  child.kill();
  throw new Error('faucet did not start');
}

const upload = async (port, ip, size) => {
  const r = await fetch(`http://127.0.0.1:${port}/feedback/screenshot`, {
    method: 'POST',
    headers: { 'content-type': 'image/png', 'x-arena-ip': ip, 'x-arena-worker': KEY },
    body: Buffer.concat([PNG, randomBytes(size)]),
  });
  return { status: r.status, body: await r.json() };
};

test('#3950 reserve blocks returning networks once non-reserve bytes are used, admits unseen networks once each, and survives restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faucet-3950-res-'));
  const DAY_BYTES = 3_000_000, SIZE = 100_000;   // reserve = 600,000; non-reserve ceiling = 2,400,000
  let srv = await startFaucet(dir, { FAUCET_SHOT_DAY_BYTES: String(DAY_BYTES) });
  try {
    // 3 stranger /24s each take up to 1/4 share (~800 KB each -> ~2.4 MB total, reaching the reserve threshold)
    for (const net of ['203.0.113', '198.18.1', '198.18.2']) {
      for (const host of [10, 11]) {
        for (let n = 0; n < 10; n++) await upload(srv.port, `${net}.${host}`, SIZE);
      }
    }
    // A 4th network gets its 1st upload from the reserve, then its 2nd upload is refused by the reserve rule
    const net4First = await upload(srv.port, '198.18.3.10', SIZE);
    assert.equal(net4First.status, 200, 'first upload of 4th network succeeds');
    const net4Second = await upload(srv.port, '198.18.3.11', SIZE);
    assert.equal(net4Second.status, 429, 'second upload from same /24 refused by reserve');
    assert.match(net4Second.body.why, /other networks/);

    // Restart faucet: day-limits.jsonl restores both dayBytes and seen networks
    srv.child.kill();
    await sleep(200);
    srv = await startFaucet(dir, { FAUCET_SHOT_DAY_BYTES: String(DAY_BYTES) });

    // Returning network is STILL refused after restart
    const net4AfterRestart = await upload(srv.port, '198.18.3.12', SIZE);
    assert.equal(net4AfterRestart.status, 429, 'returning network stays blocked from reserve after restart');

    // Unseen networks still get in from the reserve (1 upload each until day cap is hit)
    const honest1 = await upload(srv.port, '192.0.2.10', SIZE);
    assert.equal(honest1.status, 200, 'first unseen honest network succeeds after restart');
    const honest1Second = await upload(srv.port, '192.0.2.11', SIZE);
    assert.equal(honest1Second.status, 429, 'honest network cannot drain reserve with a 2nd upload');

    const honest2 = await upload(srv.port, '198.51.100.10', SIZE);
    assert.equal(honest2.status, 200, 'second unseen honest network succeeds');
    const honest3 = await upload(srv.port, '198.19.1.10', SIZE);
    assert.equal(honest3.status, 200, 'third unseen honest network succeeds');
    const honest4 = await upload(srv.port, '198.19.2.10', SIZE);
    assert.equal(honest4.status, 200, 'fourth unseen honest network succeeds');
    const honest5 = await upload(srv.port, '198.19.3.10', SIZE);
    assert.equal(honest5.status, 200, 'fifth unseen honest network succeeds');

    // Hard day cap still holds once the reserve itself is filled by distinct new networks
    const overCap = await upload(srv.port, '198.19.4.10', SIZE);
    assert.equal(overCap.status, 429, 'hard SHOT_DAY_BYTES cap still holds once reserve is exhausted');
    assert.match(overCap.body.why, /all the screenshots it keeps today/);
  } finally {
    srv.child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3950 four stranger IPv6 /32s do not close the day for a fifth IPv6 /32, and a sibling /48 in an attacker /32 is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faucet-3950-v6-'));
  const DAY_BYTES = 3_000_000, SIZE = 100_000;
  const srv = await startFaucet(dir, { FAUCET_SHOT_DAY_BYTES: String(DAY_BYTES) });
  try {
    for (const p32 of ['3fff:1', '3fff:2', '3fff:3', '3fff:4']) {
      for (let sub = 0; sub < 2; sub++) {
        for (let n = 0; n < 10; n++) await upload(srv.port, `${p32}:100${sub}:0::${n + 1}`, SIZE);
      }
    }
    // Another /48 inside one of the attacker's already-seen /32s shares that /32 -> treated as seen, refused from reserve
    const sibling48 = await upload(srv.port, '3fff:4:9999:1::1', SIZE);
    assert.equal(sibling48.status, 429, 'another /48 inside an already-seen /32 is blocked from reserve');

    // A reporter on a fresh fifth IPv6 /32 succeeds
    const honestV6 = await upload(srv.port, '3fff:5:1:1::1', SIZE);
    assert.equal(honestV6.status, 200, 'unseen IPv6 /32 reporter succeeds via reserve');
  } finally {
    srv.child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
