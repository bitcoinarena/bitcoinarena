// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4543 (audit wf20-d0-outsider-hosting-1): a stranger without bond spent every census node's "Test now" budget for the hour
// (GET /hosting/test, TEST_ASKS_PER_HOUR = 6 in all): the ask took its place before the address proved the named key at /identity. Since
// #4866 the node is tested only at the address its key announced, but anybody can announce fresh keys (held for a lookup by key, #2066) at an
// address that proves nothing, and ask from a few addresses (2 asks each) - 6 junk asks locked every honest node's Test now (and the
// installer's end-of-install check) out for an hour.
// SAFE BEHAVIOUR: an ask whose address does not prove the named key at /identity (step 1) gives its place in the shared budget back, so an
// honest node's Test now still gets its three peers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { testGame } from './plugins/sign.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
function hostedGame() {
  const dir = mkdtempSync(join(tmpdir(), 'audit-4543-'));
  const client = Buffer.from('<!doctype html><title>hosted 4543</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const g = testGame({ name: 'hosting-audit-4543', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS, clients: [fromHex(sha(client))] });
  return { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
}

test('kanban #4543: junk /hosting/test asks from a stranger do not lock out an honest node\'s Test now', async () => {
  const reg = hostedGame();
  const holderOf = () => ({ book: null, dayMs: 86400000, verdict() { return { ok: false, notYet: true }; } });
  const peers = [];
  for (let i = 0; i < 3; i++) peers.push(await serve(openStore(), { plugins: [reg], port: 0, chain: 'bitcoin-regtest', hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), anchorCensus: async () => ({ ok: false, why: 'not in this test' }) } }));
  const census = new Set(peers.map((p) => toHex(p.round.pubkey)));
  const port = 20000 + Math.floor(Math.random() * 10000);
  const node = await serve(openStore(), { plugins: [reg], port, chain: 'bitcoin-regtest', publicEndpoint: `http://127.0.0.1:${port}`, peers: peers.map((p) => `http://127.0.0.1:${p.port}`),
    hosting: { holder: holderOf(), dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), isCensusKey: (k) => census.has(k), anchorCensus: async () => ({ ok: false, why: 'no anchor' }) } });
  try {
    // THE STRANGER: fresh keys, each announced at an address that proves nothing; asks from three addresses of its own (2 asks each)
    const statuses = [];
    for (const p of peers) {
      for (let i = 0; i < 6; i++) {
        const sk = randomBytes(32), key = toHex(schnorr.getPublicKey(sk));
        const ann = signAddressAnnouncement({ node: key, endpoint: 'http://127.0.0.1:1', atMs: Date.now() }, (d) => schnorr.sign(d, sk));
        await (await fetch(`http://127.0.0.1:${p.port}/address-announcement`, { method: 'POST', body: JSON.stringify(ann) })).text();
        const r = await fetch(`http://127.0.0.1:${p.port}/hosting/test?node=${key}&games=${toHex(reg.gameId)}`, { headers: { 'x-forwarded-for': `203.0.113.${1 + (i >> 1)}` } });
        statuses.push(r.status); await r.text();
      }
    }
    console.log(`stranger asks: ${statuses.join(',')}`);
    // THE HONEST NODE's Test now (the installer's loopback self-test)
    const after = await (await fetch(`http://127.0.0.1:${port}/hosting/self-test`)).json();
    console.log(`honest self-test: ${JSON.stringify(after.test)}`);
    assert.equal(after.test.ok, true, `honest Test now refused after the stranger's junk asks: ${after.test.why}`);
    assert.equal(after.test.results.length, 3);
  } finally { await node.close(); for (const p of peers) await p.close(); }
});
