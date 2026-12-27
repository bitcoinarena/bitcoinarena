// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5986 (the owner 2026-12-22: a game opens within 2 s): GET /asset/<hash> sent a game's scripts plain - 3.9 to 4.6 MB for a small game. Packed now for an asker
// that takes it, as /site/ does; the bytes read are the hashed ones, and who asks for nothing packed gets them plain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const get = (port, path, headers = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port, path, headers }, (r) => { const p = []; r.on('data', (d) => p.push(d)); r.on('end', () => ok({ status: r.statusCode, headers: r.headers, body: Buffer.concat(p) })); }).on('error', no));

test('#5986 a game file goes packed to a browser, plain to who does not ask, and is the same file either way', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'asset-5986-')), js = Buffer.from('/* a game */ const words = "the same words again"; '.repeat(4000)), pic = Buffer.alloc(5000, 7);
  const client = Buffer.from(`<!doctype html><script src="/asset/${sha(js)}"></script><!-- /asset/${sha(pic)} -->`);
  writeFileSync(join(dir, 'a.js'), js); writeFileSync(join(dir, 'p.png'), pic); writeFileSync(join(dir, 'client.html'), client);
  const [, core] = [...ROCK_PAPER_SCISSORS.cores][0], g = testHeadToHeadGame({ name: 'asset-5986', core, clients: [fromHex(sha(client))] });
  const reg = { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href], assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js' }, { url: pathToFileURL(join(dir, 'p.png')).href, type: 'png' }] };
  const d = await serve(openStore(':memory:'), { port: 0, plugins: [reg] });
  try {
    const at = `/asset/${sha(js)}`, first = await get(d.port, at, { 'accept-encoding': 'gzip, br' });
    assert.equal(first.status, 200); assert.equal(sha(first.body), sha(js), 'the first ask is answered plain, the packing is made behind it');
    for (const [enc, open] of [['br', brotliDecompressSync], ['gzip', gunzipSync]]) {
      let r; for (let i = 0; i < 100; i++) { r = await get(d.port, at, { 'accept-encoding': enc }); if (r.headers['content-encoding']) break; await new Promise((ok) => setTimeout(ok, 20)); }
      assert.equal(r.headers['content-encoding'], enc); assert.ok(r.body.length < js.length / 5, `${r.body.length} of ${js.length}`); assert.equal(Number(r.headers['content-length']), r.body.length);
      assert.equal(sha(open(r.body)), sha(js)); assert.match(r.headers.vary, /accept-encoding/); assert.match(r.headers['cache-control'], /immutable/);
    }
    const plain = await get(d.port, at); assert.equal(plain.headers['content-encoding'], undefined); assert.equal(sha(plain.body), sha(js));
    await get(d.port, `/asset/${sha(pic)}`, { 'accept-encoding': 'br' }); await new Promise((ok) => setTimeout(ok, 100));
    assert.equal((await get(d.port, `/asset/${sha(pic)}`, { 'accept-encoding': 'br' })).headers['content-encoding'], undefined, 'a picture is packed already');
    assert.equal(sha(Buffer.from(await (await fetch(`http://127.0.0.1:${d.port}${at}`)).arrayBuffer())), sha(js), 'another seat and a browser read the hashed bytes');
  } finally { await d.close(); }
});
