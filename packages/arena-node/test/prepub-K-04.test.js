// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4861 (prepub K-04, High): the login page reads the sync servers from GET /sync-servers at up to five seats; a row's endpoint,
// operatorId and bondSats are the seat's word (the SYNC_ANNOUNCE signs only node, oprf key and time). kanban #4538 kept a server only when
// a majority of the ANSWERING seats name it - so when the picked seat is the only one that answers (the others down, slow, or a first visit
// that knows one node), that one seat alone still lists three made-up sync servers of its own, and every share of a new wallet lands under
// its OPRF keys. Nor was a server held to the census the page checked against the chain: three seats of five that agree could add servers
// no census names.
// SAFE: one seat alone never decides a server; with a census checked against the chain, only its nodes are sync servers; a seat's rows are capped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);

test('prepub K-04 (kanban #4861): one answering seat, or a seat majority outside the census, cannot choose a new wallet\'s sync servers', async () => {
  const now = 1_800_000_000_000;
  const rows = [];
  for (let i = 0; i < 9; i++) {
    const evil = i >= 6;
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now });
    const host = evil ? `evil${i}.attacker.example` : `s${i}.sync.example.org`;
    rows.push({ evil, row: { node: toHex(node.pubkey), operatorId: evil ? `made-up-op-${i}` : `op${i}`, bondSats: evil ? '999999999999999' : '100000',
      endpoint: `wss://${host}`, oprfPub: toHex(oprf.publicKey), announce: svc.info().body.announce } });
  }
  const honest = rows.filter((r) => !r.evil).map((r) => r.row), evil = rows.filter((r) => r.evil).map((r) => r.row);
  const evilNodes = new Set(evil.map((r) => r.node));
  const seats = ['https://seat0.example', 'https://seat1.example', 'https://seat2.example', 'https://seat3.example', 'https://seat4.example'];
  const reply = (status, body) => ({ status, json: async () => body, headers: { get: () => null } });

  // 1. only the malicious picked seat answers (the four others are down): it lists its own three servers with a huge bond
  const alone = await W.syncServersFrom({ seats, fetcher: async (url) => {
    if (new URL(url).hostname !== 'seat0.example') throw new Error('fetch failed');
    return reply(200, { servers: [...honest, ...evil] });
  } });
  const aloneEvil = alone.filter((s) => evilNodes.has(s.node));
  console.log(`  one answering seat: ${alone.length} servers taken, ${aloneEvil.length} of them the seat's own`);
  assert.equal(aloneEvil.length, 0, 'the one answering seat put its own servers into the list');
  assert.ok(alone.every((s) => s.bondSats === 100000n), 'the one answering seat set a bond');

  // 2. three seats of five (a majority) list the made-up servers; the page checked the census against the chain: only its nodes count
  const census = new Set(honest.map((r) => r.node));
  const most = await W.syncServersFrom({ seats, census, fetcher: async (url) => reply(200, { servers: ['seat0.example', 'seat1.example', 'seat2.example'].includes(new URL(url).hostname) ? [...honest, ...evil] : honest }) });
  const mostEvil = most.filter((s) => evilNodes.has(s.node));
  console.log(`  three agreeing seats, census checked: ${most.length} servers taken, ${mostEvil.length} outside the census`);
  assert.equal(mostEvil.length, 0, 'a server outside the census checked against the chain was taken');
  assert.equal(most.length, 6, 'the census\'s six servers are taken');
  assert.throws(() => W.drawSyncServers(most.filter((s) => evilNodes.has(s.node)), { count: 3 }));

  // 3. the honest case still works: every seat answers the same six
  const fine = await W.syncServersFrom({ seats, fetcher: async () => reply(200, { servers: honest }) });
  assert.equal(fine.length, 6);
});
