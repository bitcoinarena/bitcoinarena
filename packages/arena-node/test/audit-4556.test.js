// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4556 (audit wf20 d0-game-gossip 1): takeGame (server.js) fetches every asset a v2 package lists (withAssetsFrom: up to 1024 assets, 256 MiB, 60 s each,
// one after another) from the serving seat BEFORE verifyPackage reads the package at all. A peer (or a game author's own seat) that answers
// GET /plugin with a package that is not even the asked game - a junk manifest and a long asset list - holds takeGame (and with it the
// autoUpdate sweep, which runs one take at a time, or takeMarkets) for up to 1024 x 60 s, and has the seat download and hold up to 256 MiB.
// SAFE BEHAVIOUR: a package whose manifest is not the asked game is refused before a single asset is asked for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { PACKAGE_FORMAT_V2 } from '../src/plugin-check.js';
import { ownerSecretFromSeed, signOwnerRequest } from '../src/owner.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { withAssetsFrom } from '../src/plugin-assets.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('wf20-d0-1: a v2 package that is not the asked game is refused before any of its listed assets is fetched', async () => {
  const N = 40, DELAY_MS = 150;
  const bodies = Array.from({ length: N }, (_, i) => Buffer.from(`asset ${i} `.repeat(100)));
  const assets = bodies.map((b) => ({ hash: sha(b), type: 'data', size: b.length })).sort((x, y) => (x.hash < y.hash ? -1 : 1));
  const byHash = new Map(bodies.map((b) => [sha(b), b]));
  let assetAsks = 0, assetBytes = 0;
  // THE HOSTILE SERVING SEAT: its /plugin is a junk package (no manifest of the asked game) with a long asset list; each asset comes slowly
  const evil = createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/plugin') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ format: PACKAGE_FORMAT_V2, manifest: '00', ancestors: [], cores: [], clients: [], assets }));
    }
    const m = /^\/asset\/([0-9a-f]{64})$/.exec(u.pathname);
    if (m && byHash.has(m[1])) {
      assetAsks++;
      setTimeout(() => { const b = byHash.get(m[1]); assetBytes += b.length; res.writeHead(200); res.end(b); }, DELAY_MS);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((ok) => evil.listen(0, '127.0.0.1', ok));
  const dir = mkdtempSync(join(tmpdir(), 'wf20-d0-1-'));
  const secret = ownerSecretFromSeed(new Uint8Array(32).fill(9));
  const rec = { pubkey: toHex(schnorr.getPublicKey(secret)), claimedAtMs: 1 };
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, owner: { store: { read: () => rec, write: () => {}, writeCode: () => {} } } });
  try {
    const B = `http://127.0.0.1:${b.port}`, from = `http://127.0.0.1:${evil.address().port}`;
    const node = (await (await fetch(`${B}/owner`)).json()).node;
    const req = (args) => signOwnerRequest({ node, action: 'install', args, secret, sign: (m, k) => schnorr.sign(m, k), pubkeyOf: (k) => schnorr.getPublicKey(k) });
    const game = 'ab'.repeat(32);
    const t0 = Date.now();
    const r = await fetch(`${B}/owner/plugins/install`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req({ game, from })) });
    const j = await r.json();
    const took = Date.now() - t0;
    console.log(`install answered ${r.status} after ${took} ms: ${String(j.why).slice(0, 160)}; asset GETs the hostile seat saw: ${assetAsks}, bytes downloaded: ${assetBytes}`);
    assert.notEqual(r.status, 200, 'a junk package is never hosted');
    assert.equal(assetAsks, 0, `the seat asked the hostile seat for ${assetAsks} assets (${assetBytes} bytes, ${took} ms) of a package that is not the asked game`);
  } finally { await b.close?.(); evil.close(); }
});

test('kanban #4556: withAssetsFrom keeps one deadline for all of a package\'s assets, not one per asset', async () => {
  const bodies = Array.from({ length: 20 }, (_, i) => Buffer.from(`slow ${i}`));
  const assets = bodies.map((b) => ({ hash: sha(b), type: 'data', size: b.length })).sort((x, y) => (x.hash < y.hash ? -1 : 1));
  const byHash = new Map(bodies.map((b) => [sha(b), b]));
  let asks = 0;
  // each asset served well under the per-asset timeout (ms), all of them well over the total
  const slow = async (u) => { asks++; await new Promise((ok) => setTimeout(ok, 100)); return new Response(byHash.get(u.slice(-64))); };
  const t0 = Date.now();
  await assert.rejects(withAssetsFrom({ format: PACKAGE_FORMAT_V2, assets }, 'http://x', { fetch: slow, ms: 1000, totalMs: 450 }), /did not all come within 450 ms/);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  assert.ok(asks < 20, `asked ${asks} assets past the deadline`);
});
