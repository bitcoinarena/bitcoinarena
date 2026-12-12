// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4588 (audit wf20 d0-page-client-1): ONE sync server of a player's set (one seat) recovered the PIN offline from its own record -
// auth_pub and enc_share were keyed by that server's own POPRF output, so Evaluate(own key, id, guess) tested a guess with no server
// asked - then the seed with one online try at an honest holder. Spec §24C.1: offline PIN trying needs a threshold of the player's servers.
// SAFE: nothing one server stores is checkable with its own OPRF output (the share is masked, the auth key comes from K); the page never
// signs with a key one server's output gives; the wallet still opens with the right PIN and still forgives the tries.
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
  const nodes = [], puts = new Map(), opens = [];
  let tamper = null;   // (host, door, body) -> body: a server that answers otherwise than the service
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    nodes.push({ svc, oprf, node, host: `s${i}.sync.example.org`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') { opens.push({ host: x.host, body }); r = x.svc.open(body); }
    else if (method === 'PUT' && u.pathname === '/sync/record') { if (!puts.has(x.host)) puts.set(x.host, []); puts.get(x.host).push(body.record); r = x.svc.put(body, '203.0.113.9'); }
    else r = { status: 404, body: { why: 'no door' } };
    const b = tamper ? tamper(x.host, u.pathname, r.body) : r.body;
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => b, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000',
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  return { nodes, servers: rows.map((r) => W.serverOfRow(r)), fetcher, puts, opens, setTamper: (f) => { tamper = f; } };
}

test('kanban #4588: one sync server of the set cannot test PIN guesses offline against its own record, nor open the wallet', async () => {
  const net = network(5);
  const made = await W.createPortableWallet({ name: 'alice.w', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const evil = net.nodes.find((x) => made.set.includes(toHex(x.node.pubkey)));
  const stored = net.puts.get(evil.host).map((h) => S.decodeSyncRecord(fromHex(h))).find((r) => r.rev === 2n);
  assert.ok(stored, 'the evil server holds the real record');
  const names = ['alice', 'bob', 'alice.w', 'carol', 'satoshi'];
  const name = names.find((g) => toHex(S.lookupId(evil.node.pubkey, g)) === toHex(stored.id)) || null;
  assert.equal(name, 'alice.w', 'the name is guessable offline (the PIN is what must not be)');
  // the offline guesses: Evaluate(own OPRF key, id, guess) against auth_pub (the old auth key) and against enc_share (the old GCM seal)
  let pin = null, tried = 0;
  for (let p = 482900; p < 482930 && !pin; p++) {
    const guess = String(p).padStart(6, '0');
    tried++;
    const out = S.evaluateDirect(evil.oprf.secretKey, stored.id, guess);
    if (toHex(S.authKeyOf(out, stored.id).pub) === toHex(stored.authPub)) pin = guess;
    try { await S.openShare(S.shareKeyOf(out, stored.id), stored.encShare, stored.id, stored.rev); pin = guess; } catch { /* no oracle */ }
  }
  assert.equal(pin, null, `one sync server confirmed the player's PIN offline (${tried} guesses, no server asked)`);
  // the right PIN still opens the wallet, and the tries it spent are forgiven
  const got = await W.signInPortableWallet({ name: 'alice.w', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
  for (const node of got.opened.keys()) {
    const x = net.nodes.find((n) => toHex(n.node.pubkey) === node);
    const id = S.lookupId(x.node.pubkey, 'alice.w');
    assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin(PIN, id, x.oprf.publicKey).blinded) }, '1.1.1.1').body.tries_left, 9, 'the try was forgiven');
  }
});

test('kanban #4588: a holder that hides its record at the evaluation (an old-format answer) gets no signature it could test guesses with', async () => {
  const net = network(4);
  const made = await W.createPortableWallet({ name: 'bob.w', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const evil = net.nodes.find((x) => made.set.includes(toHex(x.node.pubkey)));
  net.setTamper((host, path, body) => (host === evil.host && path === '/sync/eval' && body ? { ...body, record: undefined } : body));
  net.opens.length = 0;
  let seed = null;
  try { seed = (await W.signInPortableWallet({ name: 'bob.w', pin: PIN, servers: net.servers, fetcher: net.fetcher })).seed; } catch { seed = null; }
  assert.equal(net.opens.filter((o) => o.host === evil.host).length, 0, 'no open (a signature under a key of the PIN) sent to the server that hid its record');
  assert.deepEqual(seed, SEED, 'the other two holders open the wallet');
});
