// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5396: a seat's data with $` $' $& in it is put into the /tx page as it is, never read as a replacement pattern
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline } from '../../../src/website/explorer/worker.js';

test("#5396 $` $' $& in the data stay data", async () => {
  const page = '<html><head><title>t</title></head><body><script src="/explorer.js"></script></body></html>';
  const env = { ASSETS: { fetch: async () => new Response(page) } };
  const data = { steps: [{ step: 'lock', why: "checked $` and $' and $& ok" }] };
  const r = await inline(env, new Request('https://explorer.example/tx/ab'), data);
  const html = await r.text();
  assert.equal((html.match(/<title>/g) || []).length, 1);
  assert.equal((html.match(/explorer\.js/g) || []).length, 1);
  const m = html.match(/window\.EXPLORER_DATA = (.*);<\/script>/);
  assert.ok(m, 'the data script is there');
  assert.deepEqual(JSON.parse(m[1]), data);
});
