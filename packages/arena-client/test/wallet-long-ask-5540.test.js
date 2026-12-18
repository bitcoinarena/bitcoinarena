// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5540: funding a pocket asks the federation and every seat; it may take longer than the plain reads' WALLET_CALL_MS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { walletFrameClient, WALLET_FRAME_PROTO, WALLET_LONG_ASKS } from '../src/wallet-frame.js';

const TRUSTED = 'https://arena-verify.github.io';
const client = (opts) => { let on = null; const posted = []; const frame = { postMessage: (m) => posted.push(m) };
  const c = walletFrameClient(frame, `${TRUSTED}/login.html`, { listen: (f) => { on = f; }, ...opts });
  return { c, posted, answer: (m, data) => on({ source: frame, origin: TRUSTED, data: { proto: WALLET_FRAME_PROTO, id: m.id, ...data } }) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#5540 a pocket.fund answered after the plain limit is still taken', async () => {
  const { c, posted, answer } = client({ ms: 50, longMs: 400 });
  const p = c.fund({ round: 'aa', msat: '1000' });
  await sleep(150);
  answer(posted[0], { ok: true, funded: true });
  assert.deepEqual(await p, { proto: WALLET_FRAME_PROTO, id: posted[0].id, ok: true, funded: true });
});

test('#5540 a plain read keeps the short limit, a long ask still ends at its own', async () => {
  const { c } = client({ ms: 50, longMs: 200 });
  const t0 = Date.now(); assert.equal((await c.balance()).why, 'the wallet did not answer'); assert.ok(Date.now() - t0 < 180);
  const t1 = Date.now(); assert.equal((await c.fund({})).why, 'the wallet did not answer'); assert.ok(Date.now() - t1 >= 190);
  for (const a of ['pocket.fund', 'pocket.key', 'collect', 'pay']) assert.ok(WALLET_LONG_ASKS.includes(a), a);
});
