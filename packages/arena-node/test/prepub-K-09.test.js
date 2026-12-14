// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4866 (prepub K-09): GET /hosting/test?node=&address=&games= fetched the caller's `address` as given - 127.0.0.1, the LAN,
// link-local, IPv6 or encoded spellings, any port - with the plain fetch, and answered how it went (an SSRF and a port scan oracle); the
// daily prober's runHostingTest did the same with a census member's word.
// SAFE BEHAVIOUR: off a devnet, runHostingTest never connects to an internal address (the guarded fetch: public name or IP only, the resolved
// address checked, no redirect); and a node's GET /hosting/test tests a node only at the address that node announced, never at one the caller
// names - nothing is asked at the caller's address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { runHostingTest } from '../src/hosting-test.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { TALLY_CORE } from './plugins/tally/index.js';
import { TALLY_RUN_TICKS } from './plugins/tally/core.js';
import { testGame } from './plugins/sign.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const sk = new Uint8Array(32).fill(5), prober = toHex(schnorr.getPublicKey(sk)), sign = (d) => schnorr.sign(d, sk);

// an internal service: counts every connection made to it
async function listener() {
  let hits = 0;
  const srv = createServer((s) => { hits++; s.destroy(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { port: srv.address().port, hits: () => hits, close: () => new Promise((r) => srv.close(r)) };
}

test('kanban #4866: off a devnet the hosting test never connects to an internal address', async () => {
  const L = await listener();
  try {
    for (const base of [`https://127.0.0.1:${L.port}`, `https://[::ffff:127.0.0.1]:${L.port}`, `https://0x7f000001:${L.port}`, `https://localhost:${L.port}`]) {
      const r = await runHostingTest({ base, subject: 'ab'.repeat(32), prober, sign, verify, game: { id: 'cd'.repeat(32), clients: ['ef'.repeat(32)] }, n: 1024, timeoutMs: 3000 });
      console.log(`${base}: passed=${r.passed} step=${r.step} ${r.why}`);
      assert.equal(r.passed, false);
    }
    assert.equal(L.hits(), 0, `the hosting test connected ${L.hits()} time(s) to a loopback service`);
  } finally { await L.close(); }
});

function hostedGame() {
  const dir = mkdtempSync(join(tmpdir(), 'prepub-k09-'));
  const client = Buffer.from('<!doctype html><title>k09</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const g = testGame({ name: 'prepub-k09', cores: new Map([[TALLY_CORE.hash, TALLY_CORE]]), runTicksMax: TALLY_RUN_TICKS, clients: [fromHex(sha(client))] });
  return { ...g, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] };
}

test('kanban #4866: GET /hosting/test does not ask an address the caller names', async () => {
  const reg = hostedGame();
  const holder = { book: null, dayMs: 86400000, verdict() { return { ok: false, notYet: true }; } };
  const P = await serve(openStore(), { plugins: [reg], port: 0, chain: 'bitcoin-regtest', hosting: { holder, dayMs: 86400000, networkIdHex: toHex(NETWORK_ID_REGTEST), anchorCensus: async () => ({ ok: false, why: 'not in this test' }) } });
  const L = await listener();
  try {
    const gid = toHex(reg.gameId);
    const stranger = 'ab'.repeat(32);
    const r = await fetch(`http://127.0.0.1:${P.port}/hosting/test?node=${stranger}&address=${encodeURIComponent(`http://127.0.0.1:${L.port}`)}&games=${gid}`);
    const j = await r.json();
    console.log(`GET /hosting/test at a caller-named address: ${r.status} ${JSON.stringify(j)}`);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(L.hits(), 0, 'the node connected to the address the caller named');
    assert.notEqual(r.status, 200);
    // a node that announced an address is still not tested at another one the caller names
    const vsk = new Uint8Array(32).fill(9), vKey = toHex(schnorr.getPublicKey(vsk));
    const ann = signAddressAnnouncement({ node: vKey, endpoint: 'http://127.0.0.1:1', atMs: Date.now() }, (d) => schnorr.sign(d, vsk));
    const took = await fetch(`http://127.0.0.1:${P.port}/address-announcement`, { method: 'POST', body: JSON.stringify(ann) });
    console.log(`announcement at P: ${took.status}`);
    const r2 = await fetch(`http://127.0.0.1:${P.port}/hosting/test?node=${vKey}&address=${encodeURIComponent(`http://127.0.0.1:${L.port}`)}&games=${gid}`);
    console.log(`GET /hosting/test of an announced node at another address: ${r2.status} ${await r2.text()}`);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(r2.status, 409);
    assert.equal(L.hits(), 0, 'the node connected to the address the caller named');
  } finally { await L.close(); await P.close(); }
});
