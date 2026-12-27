// kanban #3259: the card's test (audit tonight, faucet-3259)
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 r21 faucet 3 (P4/P5): GET /feedback/node-check (public; the bounty page's Origin header any client writes) runs ONE check at a time for
// every caller together (NODE_CHECK_BUSY) and answers every other caller 429 while it runs. A fresh check reads every listed seat (~30 s live).
// A stranger's own checks (random node keys miss the cache; 10 an hour per /64, any number of /64s) keep that one slot held back to back,
// and every honest node operator asking for their own node's checklist is refused for as long as the stranger keeps going.
// Safe: a check another caller started does not refuse an honest caller's check (it is queued or served, never 429 "a node check is running").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { faucetFixture } from './faucet-fixture.js';


test('#1489-r21-faucet-3 a stranger\'s running node checks do not refuse an honest operator\'s node check', { timeout: 60000 }, async () => {
  // the faucet's own (honest) seat: each read takes a while, as a live check over every seat takes ~30 s (0.15 s here, the pauses below to match)
  const seat = createServer((req, res) => { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url.startsWith('/network-games') ? '{"seats":[]}' : '{}'); }, 150); }).listen(0, '127.0.0.1');
  await once(seat, 'listening');
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-r21-faucet-3-'));
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: '/bin/false', FAUCET_BOUNTY_ORIGINS: 'https://bounty.test',
    FAUCET_SEASON_SEATS: `http://127.0.0.1:${seat.address().port}`, FAUCET_FEEDBACK_EXCLUDED: join(dir, 'none') });
  try {
    await new Promise((ok) => setTimeout(ok, 200));   // the start-up season read is done
    const ask = (node, ip) => fetch(`${child.url}/feedback/node-check?node=${node}`, { headers: { origin: 'https://bounty.test', 'x-forwarded-for': ip } })
      .then(async (r) => ({ status: r.status, j: await r.json() }));
    // the stranger: a random node key from one /64 of its /48, the next /64 as soon as the last check ends
    const stranger = (async () => { const out = []; for (let i = 1; i <= 4; i++) out.push(await ask(String(i).repeat(64).slice(0, 64), `2001:db8:77:${i}::1`)); return out; })();
    await new Promise((ok) => setTimeout(ok, 30));
    // the honest operator asks a few times for its own node, from its own address, while the stranger goes on
    const honest = [];
    for (let i = 0; i < 4; i++) { honest.push(await ask('ab'.repeat(32), '198.51.100.20')); if (honest.at(-1).status !== 429) break; await new Promise((ok) => setTimeout(ok, 150)); }
    const s = await stranger;
    const refused = honest.filter((x) => x.status === 429).length;
    console.log('  MEASURED:', JSON.stringify({ strangerChecks: s.map((x) => x.status), honestAsks: honest.map((x) => `${x.status} ${x.j.why || ''}`.trim()), honestRefused: refused }));
    assert.equal(refused, 0, `${refused} of ${honest.length} honest node checks refused 429 while a stranger's checks held the one slot`);
  } finally { child.close(); seat.close(); }
});
