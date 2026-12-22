// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6029: a game's files are content-addressed (/asset/<sha256>) and every reader checks the bytes against the hash, so another seat's
// page may read them. Without access-control-allow-origin a page at one seat cannot fetch a file from a fixed seat, and every seat it meets
// is a new download of the whole client (Next Block ~29 MB). The answer carries the open CORS header; bytes, etag and caching are unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { hostedPlugins } from '../src/plugins.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testGame } from './plugins/sign.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
/** One hosted test game with one client and one js asset (as audit-4633 builds it). */
function hostedWithAsset() {
  const dir = mkdtempSync(join(tmpdir(), 'asset-cors-6029-'));
  const A = Buffer.from('const A = 6029;\n'); writeFileSync(join(dir, 'a.js'), A);
  const client = Buffer.from(`<!doctype html><title>cors</title><script src="/asset/${sha(A)}"></script>`); writeFileSync(join(dir, 'client.html'), client);
  const g = testGame({ name: 'asset-cors-6029', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS, clients: [fromHex(sha(client))] });
  const hosted = hostedPlugins([{ ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href], assets: [{ url: pathToFileURL(join(dir, 'a.js')).href, type: 'js' }] }]);
  return { hosted, hash: sha(A) };
}

test('#6029 /asset/<hash> may be read by a page of another origin, bytes unchanged', async () => {
  const { hosted, hash } = hostedWithAsset();
  const seat = await serve(openStore(':memory:'), { plugins: hosted, port: 0, funded: () => true });
  try {
    const r = await fetch(`http://127.0.0.1:${seat.port}/asset/${hash}`, { headers: { origin: 'https://other-seat.example' } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), '*', 'another seat\'s page may read a hash-named file');
    assert.equal(r.headers.get('etag'), `"${hash}"`);
    assert.match(r.headers.get('cache-control') || '', /immutable/);
    assert.equal(r.headers.get('vary'), null, 'one type for these bytes: fetched ahead or loaded by a script tag, it is one cached copy');
    const b = Buffer.from(await r.arrayBuffer());
    assert.equal(createHash('sha256').update(b).digest('hex'), hash, 'the bytes are the pinned file');
  } finally { await seat.close(); }
});
