// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit hosting a10-3-2 (find only): GET /games?family=<dev>&name=<name> (kanban #4019) answers EVERY version of the family the seat holds,
// each with its whole manifest as hex, built anew on every ask (no cache, no page, no byte bound). A family whose developer signed one
// padded version an hour (each taken by the auto-update sweep; nothing is ever removed) is hundreds of 16 KiB manifests after a few weeks:
// one public ask builds and sends tens of MB from the seat's thread, and every socket that does not read keeps its own copy (#3830's
// pattern on another door). TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey, testDonationSet } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, gameIdOf, encodeManifest } from '../../arena-protocol/src/manifest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { MAX_PACKAGE_ANCESTORS, MAX_MANIFEST_BYTES } from '../src/plugin-check.js';
import { PEER_LISTING_BYTES } from '../src/peer-read.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { connect } from 'node:net';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const dir0 = mkdtempSync(join(tmpdir(), 'audit-hosting-a10-3-2-'));
const SRC = `export const DECIDE = { name: 'pad', decide(moves) { const out = {}; for (const m of moves) out[m.key] = 'DRAW'; return out; } };\n`;
const FILE = join(dir0, 'decide-pad.mjs'); writeFileSync(FILE, SRC);
const HASH = sha(Buffer.from(SRC)), CFG = '44'.repeat(32);
const DEV = testDevKey('audit hosting a10-3-2');
const SET = testDonationSet('audit hosting a10-3-2');
// clients[] is a list of hashes the package need not carry: a developer pads each version to just under MAX_MANIFEST_BYTES
const PAD = Array.from({ length: 490 }, (_, i) => Buffer.from(sha(`client ${i}`), 'hex')).sort(Buffer.compare);
const bodyOf = (version, parent) => ({ gameName: 'padgame', version, parentManifestId: parent, resultType: RESULT_TYPE.HEAD_TO_HEAD,
  cores: [{ hash: Buffer.from(HASH, 'hex'), configs: [Buffer.from(CFG, 'hex')] }], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.RANK_CURVE,
  rankNumerator: 3, rankDenominator: 4, minScore: 2, clients: PAD, gameDonationSetId: donationSetId(SET), players: 2, moveCount: 3,
  revealWindowMs: 60000n, gameDevPubkey: DEV.pubkey });
// v1..vN as an auto-updating seat holds them: each version's chain the newest MAX_PACKAGE_ANCESTORS (adoptPackage: chainHex of the old one),
// every superseded version left unloaded (loadInstalled #3679), all of them hosted (nothing is removed)
function family(n) {
  const out = [];
  let parent = NO_PARENT;
  for (let v = 1; v <= n; v++) {
    const manifest = signManifest(bodyOf(v, parent), DEV);
    out.push({ name: 'padgame', manifest, gameId: gameIdOf(manifest), donationSet: SET, clientUrls: [], unloaded: v < n,
      ancestors: out.slice(-MAX_PACKAGE_ANCESTORS).map((x) => x.manifest),
      cores: new Map([[HASH, { name: 'pad', hash: HASH, url: pathToFileURL(FILE).href, configs: new Map([[CFG, {}]]) }]]) });
    parent = out[out.length - 1].gameId;
  }
  return out;
}

test('GET /games?family= answers a bounded listing, whatever number of versions the seat holds', { timeout: 300000 }, async () => {
  const N = 720;   // one version an hour for 30 days
  const fam = family(N);
  assert.ok(encodeManifest(fam[0].manifest).length <= MAX_MANIFEST_BYTES, 'each version is within the #3847 bound');
  const s = await serve(openStore(), { plugins: fam, port: 0 });
  try {
    const url = `http://127.0.0.1:${s.port}/games?family=${toHex(DEV.pubkey)}&name=padgame`;
    const ms = [];
    let bytes = 0;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const r = await fetch(url);
      const body = Buffer.from(await r.arrayBuffer());
      ms.push(performance.now() - t0);
      assert.equal(r.status, 200);
      bytes = body.length;
    }
    ms.sort((a, b) => a - b);
    // sockets that ask and never read: each answer stays buffered in the seat (this test runs the seat in its own process)
    global.gc && global.gc();
    const rss0 = process.memoryUsage().rss;
    const socks = [];
    for (let i = 0; i < 20; i++) {
      const c = connect(s.port, '127.0.0.1'); c.pause();
      c.write(`GET /games?family=${toHex(DEV.pubkey)}&name=padgame HTTP/1.1\r\nHost: x\r\n\r\n`);
      socks.push(c);
    }
    await new Promise((ok) => setTimeout(ok, 8000));
    const grown = (process.memoryUsage().rss - rss0) / 1048576;
    for (const c of socks) c.destroy();
    console.log(`  20 unread asks: the seat's process grew ${grown.toFixed(0)} MB`);
    console.log(`  GET /games?family= with ${N} versions held: ${(bytes / 1048576).toFixed(1)} MiB per answer, median ${ms[2].toFixed(0)} ms`);
    assert.ok(bytes <= PEER_LISTING_BYTES, `one public GET /games?family= answered ${(bytes / 1048576).toFixed(1)} MiB (built on the seat's thread per ask), more than the ${PEER_LISTING_BYTES / 1048576} MiB any seat reads of a listing`);
  } finally { await s.close(); }
});
