// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4852 (prepub H-01): a "testnet test build" signed by ONE release key (key 2, held by an automated session) was taken on testnet4 and
// handed the wallet seed. A test build now takes the release threshold of the release keys, 2 of 3, like a release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import * as V from '../src/verify-page.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const hex = (b) => Buffer.from(b).toString('hex');
const T4 = hex(NETWORK_ID_TESTNET4);

function keys3() {
  const k = [0, 1, 2].map(() => generateKeyPairSync('ed25519'));
  const raw = k.map((x) => hex(x.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  return { raw, sigs: (b, which) => which.map((i) => `${raw[i]} ${sign(null, b, k[i].privateKey).toString('base64')}`).join('\n') + '\n' };
}

// one node serving a signed release marked as a testnet test build (the page's light check reads sums, sigs and the page list only)
async function node(sigsOf) {
  const list = Buffer.from(`arena-page-hashes/1\ncsp default-src 'none'\n${sha('x')}  1  index.html\n`);
  const sums = Buffer.from(`${sha(list)}  PAGE-SHA256SUMS\n${V.TESTNET_DEV.mark}  TESTNET-DEV-BUILD\n`);
  const srv = http.createServer((req, res) => {
    const b = { '/release/sums': sums, '/release/sums.sigs': Buffer.from(sigsOf(sums)), '/release/page-hashes': list }[new URL(req.url, 'http://x').pathname];
    if (!b) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'access-control-allow-origin': '*' }); res.end(b);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test('prepub H-01: the test build keys are the release set at its threshold', () => {
  assert.deepEqual([...V.TESTNET_DEV.keys], V.BUILT_IN.genesis.keys);
  assert.equal(V.TESTNET_DEV.threshold, 2);
});

test('prepub H-01: one release key alone no longer ships a testnet test build; two of three do', async () => {
  const K = keys3();
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const one = await node((s) => K.sigs(s, [1]));
  const two = await node((s) => K.sigs(s, [0, 1]));
  try {
    const r1 = await V.checkPick({ endpoint: one.base }, { localOk: true, network: T4, devKeys: K.raw, light: true });
    assert.equal(r1.ok, false, 'key 2 alone was taken as a testnet test build');
    // a caller naming one key and threshold 1 still gets 2: the floor is in the check
    const r1b = await V.checkPick({ endpoint: one.base }, { localOk: true, network: T4, devKeys: [K.raw[1]], devThreshold: 1, light: true });
    assert.equal(r1b.ok, false, 'a threshold below 2 was taken');
    const r2 = await V.checkPick({ endpoint: two.base }, { localOk: true, network: T4, devKeys: K.raw, light: true });
    assert.equal(r2.ok, true, r2.why);
    assert.equal(r2.testBuild, true);
    assert.match(r2.release.publisherName, /testnet test build, not a release/);
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); await one.close(); await two.close(); }
});
