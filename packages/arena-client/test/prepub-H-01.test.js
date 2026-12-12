// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4852 (prepub H-01) REVERTED by the owner's ruling 2026-12-12 ("4852 gilt nicht"): testnet keeps the key-2 test mode of #4507 - a
// build marked TESTNET-DEV-BUILD and signed by release key 2 alone is a testnet test build, on a chain-checked testnet4 census only. Anywhere
// else, and without the mark, the release rule stands: 2 of the 3 release keys.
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

test('#4852 reverted: on testnet4 a marked build signed by key 2 alone is a testnet test build', async () => {
  const K = keys3();
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const one = await node((s) => K.sigs(s, [1]));
  try {
    const r = await V.checkPick({ endpoint: one.base }, { localOk: true, network: T4, devKeys: [K.raw[1]], light: true });
    assert.equal(r.ok, true, r.why);
    assert.equal(r.testBuild, true);
    assert.match(r.release.publisherName, /testnet test build, not a release/);
    // the same build on any other network: no publisher signed it (the release rule, 2 of 3, is the only one there)
    const other = await V.checkPick({ endpoint: one.base }, { localOk: true, network: '00'.repeat(32), devKeys: [K.raw[1]], light: true });
    assert.equal(other.ok, false);
  } finally { Reflect.deleteProperty(globalThis, 'localStorage'); await one.close(); }
});

test('#4852 reverted: the test-build key is release key 2 only', () => {
  assert.deepEqual([...V.TESTNET_DEV.keys], [V.BUILT_IN.genesis.keys[1]]);
});
