// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A ROUND OF THE FIXTURE GIVES EVERY SEAT ITS SHARE, HOWEVER LATE ONE OF THEM DEALS (kanban #8401): seen on a loaded runner, the deal of one of
// three seats was not there when the other two formed the key; it was left out of it and never got a share ("not every seat holds its share").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound } from './lock-round-fixture.js';

test('#8401 a seat that has not dealt yet when the others ask it still gets its share of the key', async () => {
  const real = globalThis.fetch, asked = new Set(); let from = 0, refused = 0;
  // the second seat that is asked for its deal answers for three seconds that it has dealt nothing
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(String(url));
    if (/^\/dkg/.test(u.pathname)) {
      asked.add(u.port); from ||= Date.now();
      if (u.port === [...asked][1] && (opts.method || 'GET') === 'GET' && Date.now() - from < 3000) { refused++; return new Response('this node has dealt nothing for that committee', { status: 404 }); }
    }
    return real(url, opts);
  };
  let w;
  try { w = await lockRound({ n: 3 }); } finally { globalThis.fetch = real; }
  try {
    assert.ok(refused > 0, 'a seat was asked before it had dealt');
    for (const [i, d] of w.nodes.entries()) assert.deepEqual([i, d.dkg.signerNodeFor(w.c.nodes).ok], [i, true]);
  } finally { await w.close(); }
});
