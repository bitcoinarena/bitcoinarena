// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4589 (wf20 d0-collusion-hosting-2): THE AUTOMATIC MARKET TAKE (server.js takeMarkets) takes, every NETWORK_APPS_MS, the FIRST FIVE sourced markets of the
// network listing that this seat does not host - sorted by title, the title being a non-hosted game's own signed gameName - each from its first
// listing seat only, and nothing remembers a take that failed. One seat (with a developer key of its own) lists five sourced markets named to sort
// first ('0...') and answers 404 at GET /plugin for them: they are never hosted, so they stay the first five, and every honest sourced market of the
// network (its rounds open to every bonded node) is never taken automatically by any seat that reads that seat. TEST keys only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { signManifest } from '../../arena-donor/src/manifest-sign.js';
import { testDevKey } from './plugins/sign.js';
import { RESULT_TYPE, PAYOUT_RULE, NO_PARENT, MARKET_SOURCE_KIND, MARKET_READ, MARKET_RULE, encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const read = { id: 'page', socket: false, url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot', subscribe: '' };
const SOURCE = { kind: MARKET_SOURCE_KIND.URL, reads: [read], read: MARKET_READ.JSON, path: 'data.amount', rule: MARKET_RULE.ABOVE, level: '100000' };
function market(name, dev) {
  const body = { gameName: name, gameDevPubkey: dev.pubkey, version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED, cores: [], runTicksMax: 0, roundPeriodMs: 0n,
    payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0, clients: [], gameDonationSetId: b32(0xd0), outcomes: ['Yes', 'No'], attestors: [], attestThreshold: 0,
    attestDraw: { count: 7, threshold: 5 }, requiredProtocolVersion: 2, source: SOURCE };
  const m = signManifest(body, dev);
  return { id: toHex(gameIdOf(m)), manifest: toHex(encodeManifest(m)), name };
}
const EVIL = testDevKey('wf20 d0 ch 2 evil developer');
const HONEST = testDevKey('wf20 d0 ch 2 honest developer');
const honest = market('btc-above-100k', HONEST);

function listing(games, asked) {
  return createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/games') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ games: games.map((g) => ({ id: g.id, manifest: g.manifest, title: g.name })) })); }
    if (u.pathname === '/plugin') { asked.push(u.searchParams.get('game')); res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"ok":false,"why":"not here"}'); }
    res.writeHead(404); res.end('{}');
  });
}

async function run(withBlockers) {
  const asked = [];
  const blockers = withBlockers ? [1, 2, 3, 4, 5].map((i) => market(`0blocker${i}`, EVIL)) : [];
  const E = listing(blockers, asked), H = listing([honest], asked);
  await new Promise((ok) => E.listen(0, '127.0.0.1', ok)); await new Promise((ok) => H.listen(0, '127.0.0.1', ok));
  process.env.ARENA_NETWORK_APPS_MS = '300';
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'wf20-d0-ch-2-')),
    peers: [`http://127.0.0.1:${E.address().port}`, `http://127.0.0.1:${H.address().port}`] });
  delete process.env.ARENA_NETWORK_APPS_MS;
  try {
    for (let i = 0; i < 40 && !asked.includes(honest.id); i++) await new Promise((ok) => setTimeout(ok, 100));
    return { askedHonest: asked.includes(honest.id), asked: asked.length, blockerAsks: asked.filter((x) => x !== honest.id).length };
  } finally { await b.close(); await new Promise((ok) => E.close(ok)); await new Promise((ok) => H.close(ok)); }
}

test('wf20 d0-ch-2 control: without the five blockers, the seat asks for the honest sourced market', async () => {
  const r = await run(false);
  console.log('  FACTS (control):', JSON.stringify(r));
  assert.ok(r.askedHonest);
});

test('wf20 d0-ch-2: five never-installable markets listed by one seat must not keep every other sourced market from being taken', async () => {
  const r = await run(true);
  console.log('  FACTS:', JSON.stringify(r));
  assert.ok(r.askedHonest, `the honest market was never asked for: the five blockers were asked ${r.blockerAsks} times, sweep after sweep`);
});
