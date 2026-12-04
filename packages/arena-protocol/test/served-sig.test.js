// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE SIGNS WHAT IT SERVES (kanban #3975, spec §25B.7): the digest and the header of a /play and an /asset answer, pinned as vectors (a
// fixed key and BIP-340 aux randomness of zeros), and what a reader refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { servedDigest, servedHeader, parseServedHeader, servedStands, SERVED_KIND } from '../src/served-sig.js';

const hex = (b) => Buffer.from(b).toString('hex');
const SECRET = new Uint8Array(32).fill(0x11);
const NODE = schnorr.getPublicKey(SECRET);
const sign = (d) => schnorr.sign(d, SECRET, new Uint8Array(32));
const verify = (sig, d, k) => schnorr.verify(sig, d, k);
const ROUND = new Uint8Array(32).fill(0xa1), BODY = new Uint8Array(32).fill(0xb2), ASSET = new Uint8Array(32).fill(0xc3);
const TIME = 1795000000;

// computed once from the rule in served-sig.js and kept (the digests also by hand: sha256(sha256(tag)^2 || kind || subject || body || u64 time))
const VECTORS = {
  node: '4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa',
  play: { digest: 'd59a0c52e4fce8ee4bddca32f016e8e8498f0f105689af22c445ff14088178db', header: 'v1 4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa 1795000000 41859ca5a0c159e4ad8aba8c0a013bbac91e3bc03ef524dc45abab5c9fa789a6df38b06fe3772bf91e861a79b0cff829c4ca376bfcb53e3d24db07b5ccc3d484' },
  asset: { digest: '16f92070a9405f43c0fca1e9624f007b914bf5cde4117c91e34839a2bf1dfa35', header: 'v1 4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa 1795000000 c5f9ab255d89b306aeb20ab659bb19757da7dec353ee7623c4d25ee42b815faa4c4c1c4945c06e121a94c74dc39597a91b81a65d61a497c1f971bb88ecdf60b0' },
};

test('#3975 served-sig vectors: the digest and the header of a /play and an /asset answer', () => {
  const play = { kind: SERVED_KIND.PLAY, subject: ROUND, bodyHash: BODY, time: TIME };
  const asset = { kind: SERVED_KIND.ASSET, subject: ASSET, bodyHash: ASSET, time: TIME };
  const got = { node: hex(NODE), play: { digest: hex(servedDigest(play)), header: servedHeader({ ...play, nodeKey: NODE, sign }) },
    asset: { digest: hex(servedDigest(asset)), header: servedHeader({ ...asset, nodeKey: NODE, sign }) } };
  assert.deepEqual(got, VECTORS);
});

test('#3975 served-sig: it stands for its answer only - another kind, subject, body, time or key is refused', () => {
  const play = { kind: SERVED_KIND.PLAY, subject: ROUND, bodyHash: BODY, time: TIME };
  const h = servedHeader({ ...play, nodeKey: NODE, sign });
  assert.equal(servedStands(h, { ...play, node: NODE, verify }).ok, true);
  assert.equal(servedStands(h, { ...play, kind: SERVED_KIND.ASSET, verify }).ok, false, 'a /play signature is not an /asset one');
  assert.equal(servedStands(h, { ...play, subject: ASSET, verify }).ok, false);
  assert.equal(servedStands(h, { ...play, bodyHash: ASSET, verify }).ok, false, 'another body');
  assert.match(servedStands(h, { ...play, node: new Uint8Array(32).fill(2), verify }).why, /another node key/);
  const p = parseServedHeader(h);
  assert.equal(p.time, TIME);
  const later = h.replace(` ${TIME} `, ` ${TIME + 1} `);
  assert.equal(servedStands(later, { ...play, verify }).ok, false, 'the time is signed');
  for (const bad of ['', 'v2 ' + h.slice(3), h.toUpperCase(), h + ' ', `v1 ${hex(NODE)} 01 ${'0'.repeat(128)}`]) assert.equal(parseServedHeader(bad), null, bad);
  assert.throws(() => servedDigest({ ...play, kind: 4 }));
  // kanban #3997: kind 3 is an /app/<bundle>/<path> answer (spec §24C.2), never read as a /play answer of the same 32 bytes
  assert.notDeepEqual(servedDigest({ ...play, kind: 3 }), servedDigest(play));
  assert.throws(() => servedDigest({ ...play, time: -1 }));
  assert.throws(() => servedDigest({ ...play, subject: new Uint8Array(31) }));
});
