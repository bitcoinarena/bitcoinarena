// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SIGNED WORDS OF A HOSTER (kanban #3976, #3925 step 2, spec §25.3, §25B.3): the address announcement a node signs at start and at every
// address change, and its /hosting/ready answer - digests and signatures pinned as vectors (a fixed key, BIP-340 aux randomness of zeros), and
// what a reader refuses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { addressAnnouncementHash, signAddressAnnouncement, checkAddressAnnouncement, newerAnnouncement, endpointOf } from '../src/address-announcement.js';
import { hostingReadyDigest, signHostingReady, checkHostingReady, HOSTING_PROBE_BYTES, HOSTING_MIN_MBPS, HOSTING_TTFB_MS, HOSTING_PROBERS, HOSTING_PASSES } from '../src/hosting.js';

const hex = (b) => Buffer.from(b).toString('hex');
const SECRET = new Uint8Array(32).fill(0x11);
const NODE = hex(schnorr.getPublicKey(SECRET));
const sign = (d) => schnorr.sign(d, SECRET, new Uint8Array(32));
const verify = (sig, d, k) => schnorr.verify(sig, d, k);
const AT = 1795000000000;
const ROUND = 'a1'.repeat(32), GAME = 'b2'.repeat(32), CLIENT = 'c3'.repeat(32), NONCE = 'd4'.repeat(32);
const TIME = 1795000000;

// computed once from the rules in address-announcement.js and hosting.js and kept (the ready digest also by hand: sha256(sha256(tag)^2 || round ||
// game || client || nonce || u64 BE time))
const VECTORS = {
  node: '4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa',
  announcement: { digest: '6e8119286ed5588c2baa93f01ec0efbfb315f4bbe408a2224b65e1a6fedffab2', sig: 'a3ac339e25bbaf9ad2a234aab264a2d7de7951b31927c7ece063025884fdf16a5a3b4e5b262e25fbf57ed02c6ce6b972f1fd2a0c82f5cdddc688c662ee5d4046' },
  ready: { digest: 'dea695b0fd2ea64b57e55bf3dd3967d471ca726ecd6848d7b56ac7141f63e3f0', sig: '7314a0b169fd8668911d4691197792c843da83e6c109b24dca34e15919cec9e484b33147c76624cae9694d6fb83366ea60e9c965ab25980ed01b9d6098f7db24' },
};

test('#3976 vectors: the address announcement and the /hosting/ready answer', () => {
  const ann = signAddressAnnouncement({ node: NODE, endpoint: 'https://quiet-river-4821.trycloudflare.com', atMs: AT }, sign);
  const ready = signHostingReady({ node: NODE, round: ROUND, game: GAME, client: CLIENT, nonce: NONCE, time: TIME }, sign);
  const got = { node: NODE, announcement: { digest: hex(addressAnnouncementHash(ann)), sig: ann.sig }, ready: { digest: hex(hostingReadyDigest(ready)), sig: ready.sig } };
  assert.deepEqual(got, VECTORS);
  assert.deepEqual(Object.keys(ready), ['v', 'node', 'round', 'game', 'client', 'nonce', 'time', 'sig']);
});

test('#3976 the numbers of the hosting test (§25B.6)', () => {
  assert.equal(HOSTING_PROBE_BYTES, 16 * 1024 * 1024);
  assert.equal(HOSTING_MIN_MBPS, 20);
  assert.equal(HOSTING_TTFB_MS, 1000);
  assert.equal(HOSTING_PROBERS, 9);
  assert.equal(HOSTING_PASSES, 5);
});

test('#3976 a ready answer stands for its ask only', () => {
  const a = signHostingReady({ node: NODE, round: ROUND, game: GAME, client: CLIENT, nonce: NONCE, time: TIME }, sign);
  const ask = { round: ROUND, nonce: NONCE, node: NODE, client: CLIENT, verify, nowSec: TIME + 2 };
  assert.deepEqual(checkHostingReady(a, ask), { ok: true, why: null });
  assert.match(checkHostingReady(a, { ...ask, nonce: 'e5'.repeat(32) }).why, /another nonce/);
  assert.match(checkHostingReady(a, { ...ask, round: 'e5'.repeat(32) }).why, /another round/);
  assert.match(checkHostingReady(a, { ...ask, client: 'e5'.repeat(32) }).why, /another client/);
  assert.match(checkHostingReady(a, { ...ask, node: hex(schnorr.getPublicKey(new Uint8Array(32).fill(2))) }).why, /another node key/);
  assert.match(checkHostingReady(a, { ...ask, nowSec: TIME + 3600 }).why, /too far/);
  for (const k of ['game', 'client', 'time']) {
    const bent = { ...a, [k]: k === 'time' ? TIME + 1 : 'e5'.repeat(32) };
    assert.equal(checkHostingReady(bent, { ...ask, client: null }).ok, false, `${k} is signed`);
  }
  // signed by another key and named as its own: the signature is the named key's or nothing
  const other = new Uint8Array(32).fill(3);
  const forged = { ...signHostingReady({ node: hex(schnorr.getPublicKey(other)), round: ROUND, game: GAME, client: CLIENT, nonce: NONCE, time: TIME }, (d) => schnorr.sign(d, other)), node: NODE };
  assert.match(checkHostingReady(forged, ask).why, /not the node's/);
  assert.equal(checkHostingReady({ ...a, v: 2 }, ask).ok, false);
  assert.equal(checkHostingReady(null, ask).ok, false);
  assert.throws(() => hostingReadyDigest({ round: ROUND, game: GAME, client: CLIENT, nonce: 'ab', time: TIME }));
  assert.throws(() => hostingReadyDigest({ round: ROUND, game: GAME, client: CLIENT, nonce: NONCE, time: -1 }));
});

test('#3976 the announcement a new address makes stands over the old one and over an older advert', () => {
  const old = signAddressAnnouncement({ node: NODE, endpoint: 'https://old-name.trycloudflare.com', atMs: AT }, sign);
  const fresh = signAddressAnnouncement({ node: NODE, endpoint: 'https://new-name.trycloudflare.com', atMs: AT + 60000 }, sign);
  assert.equal(checkAddressAnnouncement(fresh, { verify, nowMs: AT + 60000 }).ok, true);
  assert.equal(newerAnnouncement(old, fresh), fresh);
  assert.equal(newerAnnouncement(fresh, old), fresh, 'an older one never wins');
  const entry = { pubkey: Buffer.from(NODE, 'hex'), advert: { endpoint: 'https://advertised.example', timestamp: BigInt(AT - 1) } };
  assert.equal(endpointOf(entry, new Map([[NODE, fresh]])), 'https://new-name.trycloudflare.com');
  assert.equal(endpointOf({ ...entry, advert: { ...entry.advert, timestamp: BigInt(AT + 120000) } }, new Map([[NODE, fresh]])), 'https://advertised.example', 'a newer advert stands');
  assert.equal(checkAddressAnnouncement({ ...fresh, endpoint: 'https://evil.example' }, { verify, nowMs: AT + 60000 }).ok, false);
});
