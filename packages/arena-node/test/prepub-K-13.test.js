// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #4870 (pre-release audit K-13): a faucet started without FAUCET_WORKER_KEY took x-arena-ip from any caller as its address - one
// machine reset every per-address limit and the admin code's per-caller lockout with a made-up header - and an empty refill-token file
// accepted a POST /refill with no token. Now without the key the caller is the tunnel's last x-forwarded-for hop, and an empty token is no token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEEDBACK_PER_IP_PER_DAY } from '../src/faucet.js';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const ADMIN_CODE = 'the-right-admin-code-4870';

test('#4870 K-13: without the Worker key a made-up x-arena-ip resets neither the per-address limit nor the admin lockout; an empty refill token pays nothing', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prepub-k13-'));
  writeFileSync(join(dir, 'chat-token'), 'test-token\n');
  writeFileSync(join(dir, 'refill-token'), '\n');
  const chat = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }); });
  await new Promise((ok) => chat.listen(0, '127.0.0.1', ok));
  const port = 20000 + Math.floor(Math.random() * 10000);
  const env = { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_CHAT_URL: `http://127.0.0.1:${chat.address().port}`, FAUCET_CHAT_CHANNEL: 'c',
    FAUCET_CHAT_TOKEN_FILE: join(dir, 'chat-token'), FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_REFILL_TOKEN_FILE: join(dir, 'refill-token'), FAUCET_FEEDBACK_DB: join(dir, 'feedback.db'),
    FAUCET_ADMIN_SHA256: createHash('sha256').update(ADMIN_CODE).digest('hex') };
  delete env.FAUCET_WORKER_KEY;
  const child = spawn(process.execPath, [FAUCET], { cwd: dir, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`${base}/player`); break; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    // one caller (the tunnel's hop 203.0.113.7), a new made-up address on every report
    const ask = async (headers) => (await (await fetch(`${base}/feedback`, { method: 'POST', headers, body: JSON.stringify({ text: 'a report' }) })).json());
    for (let i = 0; i < FEEDBACK_PER_IP_PER_DAY; i++) assert.equal((await ask({ 'x-arena-ip': `10.0.0.${i}`, 'x-forwarded-for': `10.9.9.${i}, 203.0.113.7` })).ok, true);
    const spoofed = await ask({ 'x-arena-ip': '10.0.1.1', 'x-forwarded-for': '10.9.9.200, 203.0.113.7' });
    // the admin code guessed: five wrong codes, then a sixth from a "new" address
    const admin = async (i, code) => (await fetch(`${base}/feedback/admin/list`, { headers: { 'x-arena-admin': code, 'x-arena-ip': `2001:db8:${(i + 1).toString(16)}::1`, 'x-forwarded-for': `10.8.8.${i}, 203.0.113.8` } })).status;
    const wrong = [];
    for (let i = 0; i < 5; i++) wrong.push(await admin(i, `guess-${i}`));
    const sixth = await admin(99, 'guess-99');
    // the refill door with an empty token file and no token in the request
    const refill = await fetch(`${base}/refill`, { method: 'POST', body: JSON.stringify({ invoice: `lntb200u1p${'q'.repeat(40)}` }) });
    console.log('  MEASURED #4870:', JSON.stringify({ spoofed: spoofed.why || spoofed.ok, wrong, sixth, refill: refill.status }));
    assert.match(String(spoofed.why), /sent all it can today/, 'a made-up x-arena-ip without the Worker key reset the per-address limit');
    assert.equal(sixth, 429, 'a made-up x-arena-ip without the Worker key reset the admin code\'s per-caller lockout');
    assert.equal(refill.status, 403, 'an empty refill-token file accepted a refill with no token');
  } finally { child.kill(); chat.close(); }
});
