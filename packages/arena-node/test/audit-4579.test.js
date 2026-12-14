// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4579 (wf1489 a20 d0-longrun-gossip-1): THE DOOR COUNTER (kanban #2901, server.js doorCount) KEEPS ONE ROW PER (METHOD, PATH, CALLER) FOR 60 s, WITH NO BOUND.
// Every request any HTTP peer sends is counted before anything else is looked at: doorCounts.set(`${method} ${url.pathname} ${ip}`, n),
// and the map is emptied only by the once-a-minute [doors] log line (which first sorts the whole map on the seat's thread). The
// path is the caller's own text - any path, 404 or not, up to the ~16 KB Node's parser takes, and new URL() re-encodes each of
// " < > ` { } to three bytes - so a stranger's minute of unique long paths is held whole in the seat's heap.
// Safe: what one caller's requests to unknown paths leave in the seat's memory is bounded - 3,000 requests with unique ~15 KB paths
// retain about what 3,000 requests of ONE such path retain (well under 20 MB more), not a copy of every path.
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc');
const settle = async () => { for (let i = 0; i < 4; i++) { gc(); await new Promise((r) => setTimeout(r, 30)); } return process.memoryUsage().heapUsed; };

// `count` pipelined GETs on one keep-alive socket; resolves when all answers' status lines have come back
const pipelined = (port, paths) => new Promise((resolve, reject) => {
  const s = connect(port, '127.0.0.1');
  let seen = 0, tail = '';
  s.on('data', (d) => {
    const txt = tail + d.toString('latin1');
    seen += (txt.match(/HTTP\/1\.1 \d\d\d /g) || []).length;
    tail = txt.slice(-16);
    if (seen >= paths.length) { s.destroy(); resolve(seen); }
  });
  s.on('error', reject);
  s.on('close', () => resolve(seen));
  s.on('connect', () => { for (const p of paths) s.write(`GET ${p} HTTP/1.1\r\nHost: seat\r\n\r\n`); });
});

const batch = async (port, mk, n) => {
  let got = 0;
  for (let i = 0; i < n; i += 100) got += await pipelined(port, Array.from({ length: Math.min(100, n - i) }, (_, k) => mk(i + k)));
  return got;
};

test('audit-4579: unique long paths from one caller are not held by the door counter (kanban #2901)', { timeout: 240000 }, async () => {
  const a = await serve(openStore(':memory:'), { port: 0 });
  try {
    const N = 3000;
    const filler = '{'.repeat(5000);            // ~5 KB on the wire, ~15 KB once new URL() percent-encodes it
    // warm-up and control: N requests to ONE such path
    await batch(a.port, () => `/x${filler}`, 50);
    const base0 = await settle();
    const ctl = await batch(a.port, () => `/x${filler}`, N);
    const same = (await settle()) - base0;
    // attack: N requests, each its own path
    const base1 = await settle();
    const att = await batch(a.port, (i) => `/x${i}${filler}`, N);
    const unique = (await settle()) - base1;
    console.log(`  FACTS: ${ctl} answers to one path retained ${(same / 1048576).toFixed(1)} MB; ${att} answers to unique paths retained ${(unique / 1048576).toFixed(1)} MB `
      + `(${(unique / Math.max(1, att) / 1024).toFixed(1)} KB per request, ${(5000 / 1024).toFixed(1)} KB sent each)`);
    assert.ok(att >= N * 0.9, `only ${att} of ${N} requests were answered`);
    assert.ok(unique - same < 20 * 1048576,
      `${att} requests with unique paths left ${(unique / 1048576).toFixed(1)} MB in the seat's heap after GC (one path: ${(same / 1048576).toFixed(1)} MB) - `
      + 'the door counter holds every caller-chosen path until its next minute');
  } finally { await a.close(); }
});
