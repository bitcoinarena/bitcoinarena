// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4650 (audit wf20 c1-seat-census #1): ONE census-key holder that commits and then answers a junk share (or no share) must not stop the census key
// from signing while the honest holders alone hold the threshold. gatherCensusSignature takes every holder that commits into the signing
// set, never checks a share against the holder's verification share and never tries again without the liar: one seat (the accused one,
// for a slash start against its own bond) blocks every slash start / fallback / liquidation the census key signs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { createCensusSigner, gatherCensusSignature } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { taggedHash, toHex } from '../../arena-protocol/src/hash.js';
import { encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';

const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const toScalar = (b) => BigInt(`0x${toHex(b)}`) % N;
const secret = (n) => taggedHash('ARENA/test/CensusSignWf20', Uint8Array.of(n));
function dealt() {
  let a0 = toScalar(secret(1));
  if (secp256k1.getPublicKey(secret(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, toScalar(secret(2)), toScalar(secret(3)), toScalar(secret(4))];
  const share = (x) => co.reduce((sum, c, i) => (sum + c * BigInt(x) ** BigInt(i)) % N, 0n);
  const commitments = co.map((c) => secp256k1.Point.BASE.multiply(c).toBytes(true));
  return { publicKey: schnorr.getPublicKey(secret(1)), share, commitments };
}
const { publicKey, share, commitments } = dealt();
const digest = taggedHash('ARENA/test/CensusSignWf20', Uint8Array.of(99));
// 7 seats, one share each, threshold 4
const record = encodeCensusKeyRecord({ networkId: new Uint8Array(32), epoch: 1, publicKey, censusHeight: 100, totalShares: 7, threshold: 4, transcriptHash: new Uint8Array(32) });
const holder = (n, xs, withCommitments = false) => {
  const key = schnorr.getPublicKey(secret(10 + n));
  const signer = createCensusSigner({ key, work: censusKeyWork, held: () => ({ shares: new Map(xs.map((x) => [x, share(x)])), record, ...(withCommitments ? { commitments } : {}) }), check: async () => ({ ok: true, digest, publicKey }) });
  return { url: `http://h${n}`, signer };
};
const wire = (holders, liar) => async (url, init) => {
  const h = holders.find((x) => url.startsWith(x.url));
  const body = JSON.parse(init.body);
  let answer = url.endsWith('/commit') ? await h.signer.takeCommit(body) : await h.signer.takeShare(body);
  // THE MALICIOUS SEAT: commits like an honest holder, then hands back a share off by one
  if (url.startsWith(liar) && url.endsWith('/share') && answer.ok) answer = { ...answer, z: ((BigInt(`0x${answer.z}`) + 1n) % N).toString(16).padStart(64, '0') };
  return { json: async () => answer };
};

test('wf20 c1 #1: six honest holders of seven still sign when the seventh commits and answers a junk share', async () => {
  const hs = [1, 2, 3, 4, 5, 6, 7].map((n) => holder(n, [n]));
  const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn: wire(hs, 'http://h7') });
  assert.equal(got.ok, true, `one holder of seven must not block the census key's signature (got: ${got.why})`);
  assert.ok(schnorr.verify(got.signature, digest, publicKey));
});

test('wf20 c1 #1: a second try (as the slash pass makes every step) also still fails while the liar is asked', async () => {
  const hs = [1, 2, 3, 4, 5, 6, 7].map((n) => holder(n, [n]));
  const tries = [];
  for (let i = 0; i < 3; i += 1) tries.push(await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn: wire(hs, 'http://h1') }));
  assert.ok(tries.some((t) => t.ok), `no try of three signed: ${tries.map((t) => t.why).join(' | ')}`);
});

test('kanban #4650: a filer that holds a share checks each share against the key\'s commitments and names the liar', async () => {
  const hs = [1, 2, 3, 4, 5, 6, 7].map((n) => holder(n, [n], true));
  const own = hs[0].signer;
  const wired = wire(hs, 'http://h4');
  const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, own, urls: hs.slice(1).map((h) => h.url), fetchFn: wired });
  assert.equal(got.ok, true, got.why);
  assert.ok(schnorr.verify(got.signature, digest, publicKey));
  const named = got.refused.filter((r) => /public share/.test(r.why)).map((r) => r.who);
  assert.deepEqual(named, ['http://h4'], 'exactly the liar is named, no honest holder');
});

test('kanban #4650: a holder that answers no share is left out of the next try', async () => {
  const hs = [1, 2, 3, 4, 5].map((n) => holder(n, [n]));
  const base = wire(hs, 'none');
  const fetchFn = async (url, init) => (url === 'http://h2/census-sign/share' && JSON.parse(init.body).signers.length ? { json: async () => ({ ok: false, why: 'no' }) } : base(url, init));
  const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn });
  assert.equal(got.ok, true, got.why);
  assert.ok(got.refused.some((r) => r.who === 'http://h2' && /gave no share/.test(r.why)));
});

test('kanban #4650: more liars than the honest holders can spare still fails closed', async () => {
  const hs = [1, 2, 3, 4, 5].map((n) => holder(n, [n]));
  const w1 = wire(hs, 'http://h1'), w2 = wire(hs, 'http://h2');
  const fetchFn = (url, init) => (url.startsWith('http://h2') ? w2(url, init) : w1(url, init));
  const got = await gatherCensusSignature({ request: {}, digest, publicKey, threshold: 4, urls: hs.map((h) => h.url), fetchFn });
  assert.equal(got.ok, false);
});
