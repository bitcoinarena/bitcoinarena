// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6209 (#6135): one node's malformed answer is left out, the others count.
// a22 n10-crypto-client 1 (kanban #6135): one census sync server that proves its OPRF evaluation but answers a malformed `nonce` throws out of
// evaluateAt (fromHex outside any try) and stops the password sign-in of a player whose set it is not in (way around #4614).
// SAFE: one server's answer is that server's; the honest holders still open the wallet.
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

function network(n) {
  const now = { t: 1_800_000_000_000 };
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    nodes.push({ svc, oprf, node, host: `s${i}.sync.example.org`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const evil = { host: null, answer: null };
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    let r = null;
    if (u.hostname === evil.host) r = evil.answer(x, method, u, body);
    if (r) { /* the hostile server's own answer */ }
    else if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000',
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  return { nodes, servers: rows.map((r) => W.serverOfRow(r)), fetcher, evil };
}
const outsider = (net, made) => net.nodes.find((x) => !made.set.includes(toHex(x.node.pubkey)));
/** A server that holds nothing, says it holds every id, and evaluates with its own announced key: `nonce` is what it answers. */
const answering = (nonce) => (x, method, u, body) => {
  if (method === 'GET' && u.pathname === '/sync/record') return { status: 200, body: { exists: true, rev: '9', threshold: 2, count: 3, locked: false } };
  if (method === 'POST' && u.pathname === '/sync/eval') {
    const ev = S.evaluatePin(x.oprf.secretKey, fromHex(body.id), fromHex(body.blinded));
    return { status: 200, body: { evaluated: toHex(ev.evaluated), proof: toHex(ev.proof), tries_left: 9, nonce } };
  }
  return null;
};
const signIn = async (net) => {
  try { return { got: await W.signInPortableWallet({ name: 'alice.w', pin: PIN, servers: net.servers, fetcher: net.fetcher }) }; }
  catch (e) { return { why: `${e.name}: ${e.message}` }; }
};
const make = (net) => W.createPortableWallet({ name: 'alice.w', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });

test('fixture: the same outside server with a well-formed nonce does not stop the sign-in', async () => {
  const net = network(5), made = await make(net);
  net.evil.host = outsider(net, made).host; net.evil.answer = answering('11'.repeat(16));
  const { got, why } = await signIn(net);
  assert.ok(got, why);
  assert.equal(toHex(got.seed), toHex(SEED));
});

test('one census server outside the wallet\'s set answering a malformed eval nonce does not stop the player signing in', async () => {
  const net = network(5), made = await make(net);
  net.evil.host = outsider(net, made).host; net.evil.answer = answering('zz');
  const { got, why } = await signIn(net);
  console.log(`  MEASURED sign-in with one server's nonce 'zz': ${got ? 'opened' : why}`);
  assert.ok(got && toHex(got.seed) === toHex(SEED), `one server outside the set stopped the sign-in: ${why}`);
});

test('one member of the 2-of-3 set answering a nonce of two bytes does not stop the player signing in', async () => {
  const net = network(5), made = await make(net);
  const member = net.nodes.find((x) => made.set.includes(toHex(x.node.pubkey)));
  net.evil.host = member.host;
  net.evil.answer = (x, method, u, body) => {
    if (method !== 'POST' || u.pathname !== '/sync/eval') return null;
    const r = x.svc.evaluate(body, '203.0.113.9');
    return { ...r, body: { ...r.body, nonce: 'abcd' } };
  };
  const { got, why } = await signIn(net);
  console.log(`  MEASURED sign-in with one member's 2-byte nonce: ${got ? 'opened' : why}`);
  assert.ok(got && toHex(got.seed) === toHex(SEED), `one member of three stopped a 2-of-3 sign-in: ${why}`);
});
