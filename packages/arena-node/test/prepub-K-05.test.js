// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4862 (prepub K-05, found on 649d8d55): each sync server stored a PIN verifier derived only from its own OPRF output (auth_pub
// and the GCM-sealed enc_share of record version 1), so one server operator tested every 6-digit PIN offline (about 47 minutes on one
// core) and, with K-04, recovered the seed. Fixed by record version 2 (kanban #4588, ec9ba10df9): the share is masked without a tag and
// the auth key comes from K, which takes a threshold of outputs; a server refuses a version 1 PUT.
// SAFE: the auditor's offline search finds nothing in what one server stores, and no server takes a version 1 record.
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
const PIN = '007351';
let counter = 11;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

function network(n) {
  const nodes = [], puts = new Map();
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 30 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 90 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => 1_800_000_000_000, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    nodes.push({ svc, oprf, node, host: `k${i}.sync.example.org`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.7');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') { if (!puts.has(x.host)) puts.set(x.host, []); puts.get(x.host).push(body.record); r = x.svc.put(body, '203.0.113.7'); }
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000',
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  return { nodes, servers: rows.map((r) => W.serverOfRow(r)), fetcher, puts };
}

test('kanban #4862 (prepub K-05): one sync server finds no PIN verifier in its own record (the auditor\'s offline search)', async () => {
  const net = network(4);
  const made = await W.createPortableWallet({ name: 'k05.player', pin: PIN, seed: fill(32, 0x33), servers: net.servers, fetcher: net.fetcher, random: rng });
  for (const evil of net.nodes.filter((x) => made.set.includes(toHex(x.node.pubkey)))) {
    const recs = net.puts.get(evil.host).map((h) => S.decodeSyncRecord(fromHex(h)));
    const stored = recs[recs.length - 1];
    assert.equal(stored.version, S.SYNC_RECORD_VERSION);
    const hits = [];
    for (let p = 7300; p < 7400; p++) {   // a window of guesses that holds the right PIN
      const guess = String(p).padStart(6, '0');
      const out = S.evaluateDirect(evil.oprf.secretKey, stored.id, guess);
      if (toHex(S.authKeyOf(out, stored.id).pub) === toHex(stored.authPub)) hits.push(`auth_pub ${guess}`);
      try { await S.openShare(S.shareKeyOf(out, stored.id), stored.encShare, stored.id, stored.rev); hits.push(`enc_share ${guess}`); } catch { /* no tag to test */ }
      S.unmaskShare(out, stored.id, stored.encShare);   // every guess unmasks some share: nothing to tell apart
    }
    assert.deepEqual(hits, [], `server ${evil.i} confirmed the PIN offline from its own record`);
  }
  const got = await W.signInPortableWallet({ name: 'k05.player', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, fill(32, 0x33), 'the right PIN still opens the wallet');
});

test('kanban #4862 (prepub K-05): a sync server takes no version 1 record (the one with a single-server verifier)', () => {
  const net = network(1), x = net.nodes[0];
  const id = S.lookupId(x.node.pubkey, 'k05.old');
  const out = S.evaluateDirect(x.oprf.secretKey, id, PIN);
  const auth = S.authKeyOf(out, id);
  const owner = fill(32, 0x44);
  const bytes = S.encodeSyncRecord({ version: 1, id, rev: 2n, threshold: 2, count: 3, index: 1, authPub: auth.pub, ownerPub: schnorr.getPublicKey(owner),
    encShare: fill(60, 1), blob: fill(60, 2) }, { signer: S.SIGNER_OWNER, secret: owner });
  const r = x.svc.put({ record: toHex(bytes) }, '203.0.113.8');
  assert.equal(r.status, 400, 'a version 1 record was stored');
});
