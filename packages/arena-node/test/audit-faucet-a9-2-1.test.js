// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// audit 2026-11-28 faucet a9-2-1 (gap in #2814): POST /feedback/screenshot gives one network (an IPv4 /24, an IPv6 /48 or /32) at most a quarter of
// the day's screenshot bytes (SHOT_NET_SHARE = 4), and nothing keeps a part of the day for networks that sent nothing yet (as #2827 does for the
// players' faucet). So four /24s of one stranger (5 addresses each, 10 uploads of 1.5 MB per address: 20 cloud VMs) hold all 300 MB, and every
// honest reporter's screenshot is refused 429 until UTC midnight. Safe: a reporter on a network that sent nothing today can still add one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { faucetFixture } from './faucet-fixture.js';

const KEY = 'k'.repeat(64);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

test('audit faucet a9-2-1: four stranger /24s do not close the day\'s screenshots for every other reporter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auditfa921-'));
  const DAY_BYTES = 3_000_000, SIZE = 100_000;   // the day scaled down 100x (300 MB / 1.5 MB uploads in production)
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_WORKER_KEY: KEY, FAUCET_FEEDBACK_DB: join(dir, 'fb.db'), FAUCET_FEEDBACK_SHOTS: join(dir, 'shots'),
    FAUCET_SHOT_DAY_BYTES: String(DAY_BYTES), FAUCET_SHOT_FREE_FLOOR_BYTES: '0' });
  const up = async (ip) => { const r = await fetch(`${child.url}/feedback/screenshot`, { method: 'POST', headers: { 'content-type': 'image/png', 'x-arena-ip': ip, 'x-arena-worker': KEY }, body: Buffer.concat([PNG, randomBytes(SIZE)]) }); return r.status; };
  try {
    let stored = 0;
    // the stranger: four /24s (203.0.113.0/24, 198.18.1.0/24, 198.18.2.0/24, 198.18.3.0/24), two addresses each, until each /24 is refused
    for (const net of ['203.0.113', '198.18.1', '198.18.2', '198.18.3'])
      for (const host of [10, 11]) for (let n = 0; n < 10; n++) if (await up(`${net}.${host}`) === 200) stored++;
    const honest = await up('192.0.2.20');   // a reporter on a fifth network, his first screenshot of the day
    console.log('  MEASURED:', JSON.stringify({ strangerNets: 4, strangerStored: stored, bytes: stored * (SIZE + PNG.length), dayCap: DAY_BYTES, honestStatus: honest }));
    assert.equal(honest, 200, 'a reporter on a network that sent nothing today can still add a screenshot');
  } finally { child.close(); }
});
