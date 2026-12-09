// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A BROWSER MAY SEND THE ENTRY PROOF (kanban #4506 (3), rc3 smoke #3896 comment 13915): every seat's preflight refused x-arena-entry-proof, so no
// browser entry into a version-40 round reached a seat of another origin. The header is allowed on the entry door, POST /entry, and nowhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';

const allowed = (r) => (r.headers.get('access-control-allow-headers') || '').split(',').map((x) => x.trim().toLowerCase());

test('#4506 (3) the preflight of POST /entry allows the entry proof header; other doors do not', async () => {
  const s = await serve(openStore(':memory:'), { port: 0 });
  try {
    const at = (p) => `http://127.0.0.1:${s.port}${p}`;
    const pre = (p) => fetch(at(p), { method: 'OPTIONS', headers: { origin: 'http://127.0.0.1:16160', 'access-control-request-method': 'POST', 'access-control-request-headers': ENTRY_PROOF_HEADER } });
    const entry = await pre('/entry');
    assert.equal(entry.status, 204);
    assert.ok(allowed(entry).includes(ENTRY_PROOF_HEADER), allowed(entry).join(', '));
    for (const h of ['content-type', 'authorization', 'x-arena-stake-lock', 'x-arena-inputs-read']) assert.ok(allowed(entry).includes(h), h);
    for (const p of ['/round', '/sync/record', '/entry-void', '/entry/x', '/']) {
      const r = await pre(p);
      assert.equal(r.status, 204);
      assert.ok(!allowed(r).includes(ENTRY_PROOF_HEADER), p + ' allows ' + ENTRY_PROOF_HEADER);
    }
  } finally { await s.close(); }
});
