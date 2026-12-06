// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService, SYNC_TRY_SPACING_MS } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x5a);
let counter = 1;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

/** `n` sync servers, each its own operator and host (or as given), behind one fetch; `down` names hosts that do not answer. */
function network(n, { operators = null, bonds = null, hosts = null } = {}) {
  const now = { t: 1_800_000_000_000 };
  const down = new Set(), failPut = new Set(), calls = [];
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = hosts ? hosts[i] : `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host, root: `https://${host}`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    if (!x || down.has(u.hostname)) throw new Error('fetch failed');
    if (method === 'PUT' && failPut.has(u.hostname)) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/unlock') r = x.svc.unlock(body);
    else if (method === 'GET' && u.pathname === '/sync/info') r = x.svc.info();
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: operators ? operators[x.i] : `op${x.i}`, bondSats: String(bonds ? bonds[x.i] : 100000),
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, servers, fetcher, down, failPut, calls, now, rows, evals: () => calls.filter((c) => c.endsWith('/sync/eval')).length };
}

import { readFileSync } from 'node:fs';

// wf1489 sm1-page-15: THE PORTABLE WALLET'S "SHORT SET" STATE IS NEVER LEFT. Spec §24C.1: "A wallet that finds fewer than all its servers
// re-shares with a new key to a full set at the next sign-in." signInPortableWallet answers needsReshare, but the login page
// (verify-page.js startLogin, the only caller) signs in and runs the app - it never calls resharePortableWallet. A 2 of 3 wallet that lost one
// server stays at 2 of 3 holders forever; when a second server leaves the census the name + PIN open nothing again.
test('wf1489 sm1-page-15: a sign-in that finds a server gone leaves the wallet short; a second loss and the name + PIN open nothing', async () => {
  const net = network(5);
  const c = await W.createPortableWallet({ name: 'frank', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  // one server of the set leaves the census (node gone for good)
  const firstGone = c.set[0];
  const census1 = net.servers.filter((s) => s.node !== firstGone);
  // THE LOGIN PAGE'S SIGN-IN (verify-page.js $('signin').onclick): signInPortableWallet, then signed(r.seed) -> runApp; nothing else
  const a = await W.signInPortableWallet({ name: 'frank', pin: PIN, servers: census1, fetcher: net.fetcher });
  assert.deepEqual(a.seed, SEED);
  assert.equal(a.needsReshare, true, 'the sign-in reads the set short');
  const page = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
  const signinHandler = page.slice(page.indexOf("$('signin').onclick"), page.indexOf("$('create').onclick"));
  const pageReshares = /resharePortableWallet/.test(signinHandler) && /needsReshare/.test(signinHandler);
  // what the next sign-ins see after a second server of the set leaves too, with the page's flow (no re-share when it does not call one)
  if (pageReshares) await W.resharePortableWallet({ name: 'frank', pin: PIN, signedIn: a, servers: census1, fetcher: net.fetcher, random: rng });
  const secondGone = c.set[1];
  const census2 = census1.filter((s) => s.node !== secondGone);
  let opened = null, why = null;
  try { opened = await W.signInPortableWallet({ name: 'frank', pin: PIN, servers: census2, fetcher: net.fetcher }); } catch (e) { why = e.message; }
  console.log(`  MEASURED sm1-page-15: login page re-shares on needsReshare: ${pageReshares}; after a second server left: ${opened ? 'opened rev ' + opened.rev : 'refused: ' + why}`);
  assert.ok(pageReshares, 'the login page acts on needsReshare (spec §24C.1: re-share to a full set at the next sign-in)');
  assert.ok(opened && opened.seed && Buffer.from(opened.seed).equals(Buffer.from(SEED)), `the wallet still opens by name + PIN after a second server left (got: ${why})`);
});
