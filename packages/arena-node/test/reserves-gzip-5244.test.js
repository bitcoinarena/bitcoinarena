// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /reserves GZIPPED TO AN ASKER THAT TAKES IT (kanban #5244). Measured on a testnet4 seat 2026-12-17: 17 GET /reserves?all=1 a minute,
// every one from another seat's reserve pass (user agent node, "accept-encoding: gzip, deflate"), 1.8 MB each - 27 MB a minute of answer
// for a body the seat keeps for a minute. Gzip makes that body 34.6 %. Same bytes once decoded; an asker that takes no gzip gets the body
// as before, and a seat's reserve pass reads a gzipped answer as a plain one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };
const get = (port, path, headers = {}) => new Promise((ok, no) => {
  request({ host: '127.0.0.1', port, path, headers }, (res) => { const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(parts) })); }).on('error', no).end();
});

test('5244: GET /reserves?all=1 is gzipped to an asker that takes it, the same JSON once decoded; plain to one that does not', async () => {
  process.env.ARENA_RESERVE_DKG = '0';
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve });
  try {
    // enough federations for a body past the 8 kB below which nothing is gzipped
    for (let i = 0; i < 80; i++) node.reserves.dkgOf(toHex(new Uint8Array(32).fill(i + 1)));
    const port = node.http.address().port;
    const plain = await get(port, '/reserves?all=1');
    const zipped = await get(port, '/reserves?all=1', { 'accept-encoding': 'gzip, deflate' });
    const keptAgain = await get(port, '/reserves?all=1', { 'accept-encoding': 'gzip, deflate' });
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['content-encoding'], undefined, 'no gzip to an asker that did not ask for it');
    assert.ok(plain.raw.length > 8192, `a body of ${plain.raw.length} bytes`);
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(zipped.raw).toString(), plain.raw.toString(), 'the same JSON once decoded');
    assert.deepEqual(keptAgain.raw, zipped.raw, 'the kept body answers the same gzip');
    const parsed = JSON.parse(plain.raw);
    assert.equal(parsed.federations.length, 80);
    console.log(`  /reserves?all=1: ${plain.raw.length} bytes plain, ${zipped.raw.length} gzipped (${(100 * zipped.raw.length / plain.raw.length).toFixed(1)} %)`);
    // and the small answer (no ?all) as before: under 8 kB nothing changes but the vary header
    const last = await get(port, '/reserves', { 'accept-encoding': 'gzip' });
    assert.equal(last.status, 200);
  } finally { await node.close(); delete process.env.ARENA_RESERVE_DKG; }
});

test('5244: a seat\'s reserve pass reads another seat\'s gzipped list as a plain one', async () => {
  process.env.ARENA_RESERVE_DKG = '0';
  const FED = toHex(new Uint8Array(32).fill(0x33));
  const KEY = new Uint8Array(33).fill(2);
  const row = (n) => ({ outpoint: `${toHex(new Uint8Array(32).fill(n))}:0`, roundId: 'aa'.repeat(32), entryId: toHex(new Uint8Array(32).fill(n)), amountMsat: '2000', image: null });
  const body = JSON.stringify({ federations: [{ federationId: FED, paidIn: [row(1), row(2), row(3)] }], pad: 'x'.repeat(20000) });
  const seen = [];
  const peer = createServer((req, res) => {
    seen.push(String(req.headers['accept-encoding'] || ''));
    if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) { res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/json' }); return res.end(gzipSync(body)); }
    res.end(body);
  });
  await new Promise((r) => peer.listen(0, '127.0.0.1', r));
  const node = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, funded: () => true, poolCurve: curve });
  try {
    let asked = 0;
    const port = { async status() { asked++; throw new Error('status timed out'); }, async contractId() { return 'x'; } };
    const guardians = { [FED]: { members: [], peers: [`http://127.0.0.1:${peer.address().port}`] } };
    const r = await node.reserves.peerRound({ guardians, keyFor: async () => KEY, portOf: async () => port, now: () => 0 });
    assert.match(seen[0], /\bgzip\b/, `the pass asks with accept-encoding gzip (${seen[0]})`);
    assert.equal(r.checks, 3, 'every row of the gzipped list checked');
    assert.equal(asked, 3);
  } finally { await node.close(); peer.close(); delete process.env.ARENA_RESERVE_DKG; }
});
