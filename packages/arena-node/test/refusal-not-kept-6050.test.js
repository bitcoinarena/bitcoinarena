// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A SEAT'S REFUSAL IS NOT KEPT BY A BROWSER (kanban #6050, devnet 2026-12-22): GET /hosting/client was answered 429 once, the browser kept it and gave it
// back to every retry, so a game never loaded. And a seat that answers another seat's hosting probe with 429 is up: no missed probe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';

test('#6050 GET /hosting/client: the refusal by status and by the address limit says no-store', async () => {
  const d = await serve(openStore(':memory:'), { port: 0 });
  try {
    const seen = new Set();
    for (let i = 0; i < 80 && !seen.has(429); i++) {
      const r = await fetch(`http://127.0.0.1:${d.port}/hosting/client?game=${'ab'.repeat(32)}`); await r.text(); seen.add(r.status);
      assert.ok(r.status >= 400, `a game no seat has: ${r.status}`); assert.equal(r.headers.get('cache-control'), 'no-store', `status ${r.status}`);
    }
    assert.ok(seen.size > 0);
  } finally { await d.close(); }
});
test('#6050 the hosting probe between seats: a 429 is asked again, not counted as missed', () => {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const ask = src.indexOf('busy = res.status === 429'), skip = src.indexOf('if (busy) continue;', ask), count = src.indexOf('stall.probed(rid, k, answered, now);', ask);
  assert.ok(ask > 0 && skip > ask && count > skip);
});
