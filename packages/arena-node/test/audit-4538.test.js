// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4538 (wf20 d0-pat-client-1) (P1/P8): the login page takes the sync-server rows of GET /sync-servers at ONE seat as sent - bondSats, operatorId and
// endpoint are not covered by the node's signed SYNC_ANNOUNCE, and a node key no other asked seat (nor the census) names is taken. One
// malicious seat (the picked node, asked first) lists three made-up sync servers of its own (fresh keys, self-signed announcements, three
// made-up operator ids and hosts) with a huge bond: createPortableWallet draws all of them, so the attacker holds every share under its own
// OPRF keys and opens the wallet seed offline by guessing the PIN.
// SAFE: a wallet's shares never all (not a threshold of them) land on servers that only one seat of the asked ones names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';

test('audit-4538 (kanban #4538, wf20-d0-pat-client-1): one seat\'s unsigned bondSats/operatorId rows put every share of a new wallet on its own servers', async () => {
  const now = 1_800_000_000_000;
  const servers = [];
  const mk = (i, evil) => {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = evil ? `evil${i}.attacker.example` : `s${i}.sync.example.org`;
    const row = { node: toHex(node.pubkey), operatorId: evil ? `made-up-op-${i}` : `op${i}`, bondSats: evil ? '999999999999999' : '100000',
      endpoint: `wss://${host}`, oprfPub: toHex(oprf.publicKey), announce: svc.info().body.announce };
    servers.push({ svc, oprf, host, row, evil, puts: [] });
  };
  for (let i = 0; i < 6; i++) mk(i, false);          // six honest census sync servers
  for (let i = 6; i < 9; i++) mk(i, true);           // three servers the malicious seat runs (not in any census)
  const honestRows = servers.filter((s) => !s.evil).map((s) => s.row);
  const evilRows = servers.filter((s) => s.evil).map((s) => s.row);
  const byHost = new Map(servers.map((s) => [s.host, s]));
  const seats = ['https://seat0.example', 'https://seat1.example', 'https://seat2.example', 'https://seat3.example', 'https://seat4.example'];
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), method = init.method || 'GET';
    const reply = (status, body) => ({ status, json: async () => body, headers: { get: () => null } });
    if (u.pathname === '/sync-servers') {
      // seat0 (the malicious one) lists the honest rows AND its own three; the four honest seats list only the census's six
      return reply(200, { servers: u.hostname === 'seat0.example' ? [...honestRows, ...evilRows] : honestRows });
    }
    const x = byHost.get(u.hostname);
    if (!x) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') { x.puts.push(body.record); r = x.svc.put(body, '203.0.113.9'); }
    else r = { status: 404, body: { why: 'no door' } };
    return reply(r.status, r.body);
  };

  const list = await W.syncServersFrom({ seats, fetcher });
  // kanban #4538: one seat neither adds servers nor inflates a bond nor moves an endpoint of a server the others name
  assert.equal(list.length, 6, 'only the servers a majority of the seats name');
  const lie = await W.syncServersFrom({ seats, fetcher: async (url) => ({ status: 200, headers: { get: () => null },
    json: async () => ({ servers: new URL(url).hostname === 'seat0.example' ? honestRows.map((r) => ({ ...r, bondSats: '999999999999999' })) : honestRows }) }) });
  assert.ok(lie.every((s) => s.bondSats === 100000n), 'the bond is what the majority says');
  const moved = await W.syncServersFrom({ seats: seats.slice(0, 2), fetcher: async (url) => ({ status: 200, headers: { get: () => null },
    json: async () => ({ servers: new URL(url).hostname === 'seat0.example' ? honestRows.map((r) => ({ ...r, endpoint: 'wss://evil.attacker.example' })) : honestRows }) }) });
  assert.equal(moved.length, 0, 'two seats that disagree on every endpoint: no server is taken');
  const seed = fill(32, 0x5a);
  const made = await W.createPortableWallet({ name: 'alice.wallet', pin: PIN, seed, servers: list, fetcher });
  const evilNodes = new Set(evilRows.map((r) => r.node));
  const onEvil = made.set.filter((n) => evilNodes.has(n));
  console.log(`  wallet set ${made.threshold} of ${made.count}; on servers only seat0 named: ${onEvil.length}`);

  // the attacker's offline step: its own OPRF secret keys + a PIN guess open every share it holds
  let recovered = null;
  const shares = [];
  for (const s of servers.filter((x) => x.evil)) {
    const last = s.puts.map((h) => S.decodeSyncRecord(Buffer.from(h, 'hex'))).filter((r) => r.rev === 2n).pop();
    if (!last) continue;
    const out = S.evaluateDirect(s.oprf.secretKey, last.id, PIN);
    const y = S.unmaskShare(out, last.id, last.encShare);   // kanban #4588: version 2 records mask the share
    shares.push({ x: last.index, y, blob: last.blob });
  }
  if (shares.length >= made.threshold) {
    const K = S.shamirJoin(shares.map(({ x, y }) => ({ x, y })));
    const blob = await S.openBlob(K, shares[0].blob, 2n);
    recovered = blob.seed;
    console.log(`  attacker recovered the wallet seed offline: ${recovered === toHex(seed)}`);
  }
  assert.ok(onEvil.length < made.threshold, `a threshold of shares (${onEvil.length} of ${made.count}) sits on servers only one seat named`);
  assert.notEqual(recovered, toHex(seed), 'the malicious seat opened the new wallet\'s seed');
});
