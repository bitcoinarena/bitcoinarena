// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit opr a10-2-1 (find-only): the Orange Pill Run admin door still has the faucet's pre-#3823 gate. Wrong admin codes are counted per
// IPv6 /64 (ipKey) and in one all-callers bucket that only refuses callers who guessed wrong themselves (#3263/#3284), so every fresh /64 of
// one /48 gets its own guesses checked after the global limit, and the per-caller map has no size bound. The faucet fixed this in #3823
// (per-network counts by ipNetsOf, ADMIN_FAILS_MOST); opr-service.mjs adminGate never got it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { world } from './server-helpers.mjs';

async function serve(w) {
  const srv = createServer((q, s) => w.opr.handle(q, s));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (path, ip, code) => {
    const r = await fetch(base + path, { headers: { 'x-arena-worker': 'wk-secret', 'x-arena-ip': ip, 'x-arena-admin': code } });
    return { status: r.status, json: await r.json() };
  };
  return { srv, call };
}

test('a stranger on one IPv6 /48 cannot keep guessing the OPR admin code from fresh /64s past the all-callers limit', async () => {
  const w = world({ start: '2026-12-01T10:00:00Z', cfg: { workerKey: 'wk-secret', entrySats: 0 } });
  const { srv, call } = await serve(w);
  try {
    // 30 wrong codes (ADMIN_TRIES_ALL), 5 from each of six /64s of 2001:db8:77::/48, through the site Worker (x-arena-ip = cf-connecting-ip)
    for (let n = 1; n <= 6; n++) for (let i = 0; i < 5; i++) await call('/admin/rounds', `2001:db8:77:${n}::1`, `guess-${n}-${i}`);
    // then one wrong code from each of 60 fresh /64s of the same /48: each is still compared with the admin hash (403), none refused (429)
    let checked = 0;
    for (let n = 100; n < 160; n++) { const r = await call('/admin/rounds', `2001:db8:77:${n.toString(16)}::1`, `guess-${n}`); if (r.status === 403) checked++; }
    // the owner from another network with the right code still gets in (#3263 kept)
    const owner = await call('/admin/rounds', '203.0.113.7', 'letmein');
    assert.equal(owner.status, 200, `the owner with the right code got ${owner.status}`);
    assert.equal(checked, 0, `after the all-callers limit of 30, ${checked} of 60 wrong admin codes from fresh /64s of one /48 were still checked (403, not 429): the admin code can be guessed online from one network without a limit (faucet fixed this in #3823, the OPR gate did not get it)`);
  } finally { srv.close(); w.opr.close(); }
});
