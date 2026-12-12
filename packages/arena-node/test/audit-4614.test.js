// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4614 (audit wf20 d0-page-client 2): ONE sync server of the census (any seat holding a SYNC_ANNOUNCE, not even in the player's set) answers GET /sync/record
// for every id. The wallet asks EVERY server of the census (probe) and takes each answer as sent: rev that BigInt cannot read throws out of
// Promise.all (sign-in and create fail for every player), and 'exists, rev 2' for any id makes every sign-in name 'taken'.
// SAFE: one server's answer is that server's; the honest holders still open the wallet, and a name is free unless a holder proves it taken.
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


test('wf20-d0-2a: one census server answering GET /sync/record with a junk rev does not stop the player signing in at the honest holders', async () => {
  const net = network(5);
  const made = await W.createPortableWallet({ name: 'alice.w', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  // a server outside the player's set turns hostile after the create
  const out = net.nodes.find((x) => !made.set.includes(toHex(x.node.pubkey)));
  const net2 = { ...net };
  const evil = { i: out.i, body: { exists: true, rev: 'not-a-number', threshold: 2, count: 3, locked: false } };
  const fetcher = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === out.host && (init.method || 'GET') === 'GET' && u.pathname === '/sync/record') return { status: 200, json: async () => evil.body, headers: { get: () => null } };
    return net2.fetcher(url, init);
  };
  let got = null, why = null;
  try { got = await W.signInPortableWallet({ name: 'alice.w', pin: PIN, servers: net.servers, fetcher }); } catch (e) { why = `${e.name}: ${e.message}`; }
  console.log(`  MEASURED wf20-d0-2a: sign-in with one junk /sync/record answer: ${got ? 'opened' : why}`);
  assert.ok(got && toHex(got.seed) === toHex(SEED), `one server's junk rev stopped the sign-in: ${why}`);
});

test('wf20-d0-2b: one census server answering "exists, rev 2" for every id does not make every sign-in name taken', async () => {
  const net = network(5, { i: 4, body: { exists: true, rev: '2', threshold: 2, count: 3, locked: false } });
  let made = null, why = null;
  try { made = await W.createPortableWallet({ name: 'bob.fresh', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng }); } catch (e) { why = e.message; }
  console.log(`  MEASURED wf20-d0-2b: create of a fresh name with one lying server: ${made ? 'created' : why}`);
  assert.ok(made, `one server's word made a fresh name taken: ${why}`);
});

test('kanban #4614: the lying server is left out of the set, and a name a real wallet holds (two or more holders) is still taken', async () => {
  const net = network(5, { i: 4, body: { exists: true, rev: '2', threshold: 2, count: 3, locked: false } });
  const made = await W.createPortableWallet({ name: 'carol.w', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  assert.ok(!made.set.includes(toHex(net.nodes[4].node.pubkey)), 'the server that claims every name was drawn into the set');
  await assert.rejects(W.createPortableWallet({ name: 'carol.w', pin: '999999', seed: fill(32, 1), servers: net.servers, fetcher: net.fetcher, random: rng }), /taken/);
  const got = await W.signInPortableWallet({ name: 'carol.w', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.equal(toHex(got.seed), toHex(SEED));
});
