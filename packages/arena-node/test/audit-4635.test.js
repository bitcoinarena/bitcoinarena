// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4635 (wf20 d0-page-client 3): ONE sync server of the census, NOT in the player's set, answers GET /sync/record { exists, rev: 2^64 - 1 } for every
// id. resharePortableWallet takes the highest rev ANY server probed as `top` and writes rev = top + 1, which the record's u64 field wraps to 0:
// every holder refuses it (409 not higher) - the player cannot change the PIN nor re-share to a full set while that one server answers so.
// SAFE: a rev named by a server that holds no record of this wallet (it opened nothing) does not set the re-share's rev; the new PIN is written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x5a);
let counter = 7;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

function network(n, evil = null) {
  const now = { t: 1_800_000_000_000 };
  const nodes = [], puts = new Map();
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (evil && x.i === evil.i && method === 'GET' && u.pathname === '/sync/record') r = { status: 200, body: evil.body };
    else if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') { if (!puts.has(x.host)) puts.set(x.host, []); puts.get(x.host).push(body.record); r = x.svc.put(body, '203.0.113.9'); }
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000',
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, servers, fetcher, puts };
}



test('wf20-d0-3: one non-holder server naming rev 2^64-1 does not stop the player changing the PIN (re-share)', async () => {
  const net = network(5);
  await W.createPortableWallet({ name: 'frank', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const a = await W.signInPortableWallet({ name: 'frank', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  const out = net.nodes.find((x) => !a.set.includes(toHex(x.node.pubkey)));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === out.host && (init.method || 'GET') === 'GET' && u.pathname === '/sync/record')
      return { status: 200, json: async () => ({ exists: true, rev: '18446744073709551615', threshold: 2, count: 3, locked: false }), headers: { get: () => null } };
    return net.fetcher(url, init);
  };
  let r = null, why = null;
  try { r = await W.resharePortableWallet({ name: 'frank', pin: PIN, newPin: 'correct horse battery', signedIn: a, servers: net.servers, fetcher, random: rng }); } catch (e) { why = e.message; }
  console.log(`  MEASURED wf20-d0-3: re-share to a new PIN with one lying non-holder: ${r ? `rev ${r.rev}, written ${r.written.length}, failed ${r.failed ? r.failed.why : 'none'}` : why}`);
  assert.ok(r && r.failed === null, `one non-holder's rev stopped the PIN change: ${r && r.failed ? r.failed.why : why}`);
  const b = await W.signInPortableWallet({ name: 'frank', pin: 'correct horse battery', servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(b.seed, SEED);
});
