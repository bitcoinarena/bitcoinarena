// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5986, measured on testnet4 seats 2026-12-23: after each restart a seat's first player got the day's game scripts plain (16.7 MB for four games, 4.4 MB packed),
// because a packed copy was made only behind the first ask. What players load now is packed before they ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFile } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import * as SC from '../src/site-compress.js';
import { pageHashesText, PAGE_HASHES_FILE } from '../src/app-bundle.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';

const sha = (b) => createHash('sha256').update(b).digest('hex'), wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const get = (port, path, headers = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port, path, headers }, (r) => { const p = []; r.on('data', (d) => p.push(d)); r.on('end', () => ok({ status: r.statusCode, enc: r.headers['content-encoding'] || null, body: Buffer.concat(p) })); }).on('error', no));

test('#5986 after a start the first ask for a file players load now is answered packed: the page, and the scripts of a game with an open round', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-ahead-')), text = (w) => Buffer.from(`/* ${w} */ const words = "the same words again"; `.repeat(4000)), [, core] = [...ROCK_PAPER_SCISSORS.cores][0];
  const game = (name) => { const js = text(name), client = Buffer.from(`<!doctype html><title>${name}</title><script src="/asset/${sha(js)}"></script>`); writeFileSync(join(dir, `${name}.js`), js); writeFileSync(join(dir, `${name}.html`), client);
    const g = testHeadToHeadGame({ name, core, clients: [fromHex(sha(client))], revealWindowMs: 3600000n }); return { js, reg: { ...g, clientUrls: [pathToFileURL(join(dir, `${name}.html`)).href], assets: [{ url: pathToFileURL(join(dir, `${name}.js`)).href, type: 'js' }] } }; };
  const played = game('pack-played'), idle = game('pack-idle'), page = { 'index.html': text('page'), 'legacy/old.js': text('old') }, app = mkdtempSync(join(tmpdir(), 'pack-app-'));
  writeFileSync(join(app, 'index.html'), page['index.html']); writeFileSync(join(app, PAGE_HASHES_FILE), pageHashesText({ csp: "default-src 'none'", cspLegacy: "default-src 'self'", files: page }));
  const was = process.env.ARENA_APP_DIR; process.env.ARENA_APP_DIR = app; const slot = bondedChainSlot();
  const d = await serve(openStore(':memory:'), { plugins: [played.reg, idle.reg], port: 0, ...opts, stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, packAheadAfterMs: 300 });
  try {
    const other = new Uint8Array(32).fill(0x44), drafted = { ...contractFor([d.round.pubkey, schnorr.getPublicKey(other)], 1000n, [`http://127.0.0.1:${d.port}`]), gameId: played.reg.gameId, protocolVersion: 40,
      simCoreHash: fromHex(core.hash), configHash: fromHex([...core.configs.keys()][0]), minScore: 2 };
    d.round.open({ ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [`ws://127.0.0.1:${d.port}`, 'https://other-node.example'], hostedGames: [played.reg.gameId],
      protocolVersions: Array.from({ length: 40 }, (_, i) => i + 1), signers: [d.round.identity.secret, other] }).censusRoot });
    await wait(2500);
    const br = { 'accept-encoding': 'gzip, deflate, br, zstd' }, a = await get(d.port, `/asset/${sha(played.js)}`, br), p = await get(d.port, '/site/index.html', br);
    assert.equal(a.enc, 'br', 'the game with an open round'); assert.equal(sha(brotliDecompressSync(a.body)), sha(played.js));
    assert.equal(p.enc, 'br', 'the page'); assert.equal(sha(brotliDecompressSync(p.body)), sha(page['index.html']));
    assert.equal((await get(d.port, `/asset/${sha(idle.js)}`, br)).enc, null, 'a game nobody can play now is not packed ahead');
    const plain = await get(d.port, `/asset/${sha(played.js)}`); assert.equal(plain.enc, null); assert.equal(sha(plain.body), sha(played.js), 'who asks for nothing packed gets it plain');
  } finally { await d.close(); if (was === undefined) delete process.env.ARENA_APP_DIR; else process.env.ARENA_APP_DIR = was; }
});

test('#5986 one file at a time, what comes later is made too, a file that cannot be read holds nothing up, and stop ends it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pack-one-')), file = (n) => { const b = Buffer.from(`/* ${n} */ x();`.repeat(3000)), abs = join(dir, n); writeFileSync(abs, b); return { abs, sha: sha(b), type: 'text/javascript', size: b.length }; };
  let now = 0, most = 0, asks = 0; const read = (abs, cb) => { now += 1; most = Math.max(most, now); setTimeout(() => readFile(abs, (e, b) => { now -= 1; cb(e, b); }), 20); };
  const files = [file('a.js'), { ...file('b.js'), abs: join(dir, 'gone.js'), sha: 'cc'.repeat(32) }, null, file('c.js'), { ...file('d.png'), type: 'image/png' }];
  const p = SC.packAhead({ wanted: () => { asks += 1; return files; }, afterMs: 1, everyMs: 50, gapMs: 1, read });
  assert.equal(await p.first, 2); assert.equal(most, 1);
  const late = file('late.js'); files.push(late); await wait(600); assert.ok(SC.siteCompressed(late.abs, late.sha, 'br'), 'a new version');
  p.stop(); await wait(60); const n = asks; await wait(200); assert.equal(asks, n);
});
