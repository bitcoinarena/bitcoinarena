// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7862: a lock posted again while the seat still checks it waits for that check: the federation is asked once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo } from './test-clock.js';

const pause = (ms) => new Promise((go) => setTimeout(go, ms));

test('#7862 a lock posted again while it is checked costs no second check', async () => {
  const port = lockPort(), status = port.status.bind(port);
  let asked = 0;
  port.status = async (o) => { asked++; await pause(700); return status(o); };
  const w = await lockRound({ n: 2, leadMs: 600000, port });
  const real = globalThis.fetch, held = {};
  try {
    const d = w.nodes[0];
    skipTo(Number(w.c.committeeTimeMs) + 20);
    // the player's two locks are made and funded, and held back from the doors
    globalThis.fetch = (url, o) => {
      const u = new URL(String(url && url.url ? url.url : url));
      if (o?.method === 'POST' && ['/lock', '/fee-lock'].includes(u.pathname)) {
        if (u.port === String(d.port)) held[u.pathname] = { url: String(u), body: Buffer.from(o.body).toString('utf8') };
        return Promise.resolve(new Response('held back', { status: 201 }));
      }
      return real(url, o);
    };
    const P = { name: 'p', key: b32(0x61), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] };
    await lockAndPlay(w, P, { only: [0], noMarks: true });
    globalThis.fetch = real;
    const post = async (at, body = at.body) => { const r = await real(at.url, { method: 'POST', body }); return { status: r.status, words: await r.text() }; };
    const other = (at) => { const f = JSON.parse(at.body); f.expiration += 1; return JSON.stringify(f); };
    const stake = held['/lock'], fee = held['/fee-lock'];

    asked = 0;
    const [odd, ...same] = await Promise.all([post(stake, other(stake)), ...Array.from({ length: 6 }, () => post(stake))]);
    console.log('  MEASURED #7862 stake:', JSON.stringify({ asked, same: [...new Set(same.map((a) => a.status))], odd: odd.status }));
    assert.equal(asked, 2, 'one check for the six equal posts, one for the other fields');
    assert.equal(same[0].status, 201, same[0].words);
    assert.deepEqual(same, Array(6).fill(same[0]));
    assert.equal(odd.status, 409, odd.words);

    // a check that throws answers every post that waited for it, and the next post starts anew
    const put = d.round.putFeeLock.bind(d.round);
    d.round.putFeeLock = () => { d.round.putFeeLock = put; throw new Error('the store failed once'); };
    asked = 0;
    const failed = await Promise.all([post(fee), post(fee), post(fee)]);
    console.log('  MEASURED #7862 throws:', JSON.stringify({ asked, statuses: failed.map((a) => a.status) }));
    assert.equal(asked, 1);
    assert.ok(failed[0].status >= 400, failed[0].words);
    assert.deepEqual(failed, Array(3).fill(failed[0]));
    const again = await post(fee);
    assert.equal(again.status, 201, again.words);
    assert.equal(asked, 2);
  } finally { globalThis.fetch = real; await w.close(); }
});
