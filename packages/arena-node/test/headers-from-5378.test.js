// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5378: GET /headers?from=<height> serves only the headers from that height on, the same 80-byte records, and names the
// height in X-Arena-Headers-From (exposed to a page). A bad height is refused (400); a height past the tip is an empty answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { HOSTED } from './plugins/hosted.js';

const N = 5;
const chain = new Uint8Array(N * HEADER_BYTES);
for (let i = 0; i < N; i++) chain.fill(i + 1, i * HEADER_BYTES, (i + 1) * HEADER_BYTES);

test('kanban #5378: /headers?from=<height> answers the headers from that height on, and says the height', async () => {
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, headerBytes: () => chain });
  const at = (q) => fetch(`http://127.0.0.1:${node.port}/headers${q}`);
  try {
    const r = await at('?from=3');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-arena-headers-from'), '3');
    assert.match(r.headers.get('access-control-expose-headers') || '', /x-arena-headers-from/);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), chain.subarray(3 * HEADER_BYTES));

    const zero = await at('?from=0');
    assert.equal(zero.status, 200);
    assert.deepEqual(new Uint8Array(await zero.arrayBuffer()), chain);

    // past the tip: nothing new, not an error
    for (const h of [N, N + 100]) {
      const past = await at(`?from=${h}`);
      assert.equal(past.status, 200, `from=${h}`);
      assert.equal(past.headers.get('x-arena-headers-from'), String(h));
      assert.equal((await past.arrayBuffer()).byteLength, 0);
    }

    // a bad height is refused by name
    for (const q of ['-1', 'abc', '1.5', '', '1e3', '0x10', '1000000000', '100000001', ' 3']) {
      const bad = await at(`?from=${encodeURIComponent(q)}`);
      assert.equal(bad.status, 400, `from=${JSON.stringify(q)}`);
      assert.match(await bad.text(), /from must be a block height/);
    }

    // the whole chain without the parameter, unchanged and without the height header
    const all = await at('');
    assert.equal(all.status, 200);
    assert.equal(all.headers.get('x-arena-headers-from'), null);
    assert.deepEqual(new Uint8Array(await all.arrayBuffer()), chain);
  } finally { await node.close(); }
});
