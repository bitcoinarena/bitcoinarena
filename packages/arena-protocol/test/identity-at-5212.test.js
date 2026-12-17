// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5212 (the #3751 ruling of 2026-12-16, rule 2): a seat's key proven at the exact URL asked - tagged_hash("ARENA/v1/IdentityAt",
// nonce || url || time) - and the asker's check, verifyIdentityAt: another URL, another nonce or more than 5 minutes off is no proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { identityAtDigest, identityUrlKey, verifyIdentityAt, IDENTITY_AT_SKEW_S, IDENTITY_URL_MAX } from '../src/identity-proof.js';
import { taggedHash, toHex } from '../src/hash.js';
import { utf8Encode } from '../src/utf8.js';

const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
const secret = new Uint8Array(32).fill(7), key = toHex(schnorr.getPublicKey(secret));
const nonce = new Uint8Array(32).fill(0xab);
const T = 1_800_000_000;
const answerFor = (url, { n = nonce, time = T, sk = secret } = {}) => {
  const u = identityUrlKey(url);
  return { node: toHex(schnorr.getPublicKey(sk)), nonce: toHex(n), url: u, time, urlSig: toHex(schnorr.sign(identityAtDigest(n, u, time), sk)) };
};

test('#5212 the byte layout: nonce (32) || url UTF-8 || time u64 big-endian, under the tag ARENA/v1/IdentityAt', () => {
  const url = 'https://host.example/seat-3';
  const u = utf8Encode(url);
  const msg = new Uint8Array([...nonce, ...u, 0, 0, 0, 0, 0x6b, 0x49, 0xd2, 0x00]);   // 1_800_000_000 = 0x6B49D200
  assert.equal(toHex(identityAtDigest(nonce, url, T)), toHex(taggedHash('ARENA/v1/IdentityAt', msg)));
  assert.throws(() => identityAtDigest(nonce.slice(1), url, T), /32-byte nonce/);
  assert.throws(() => identityAtDigest(nonce, 'ftp://x.example/a', T), /http\(s\) URL/);
  assert.throws(() => identityAtDigest(nonce, url, 1.5), /whole seconds/);
});

test('#5212 identityUrlKey: one spelling for both sides', () => {
  assert.equal(identityUrlKey('HTTPS://Host.Example./Seat-3/'), 'https://host.example/Seat-3');
  assert.equal(identityUrlKey('wss://host.example:8443/a//'), 'https://host.example:8443/a');
  assert.equal(identityUrlKey('https://host.example:443'), 'https://host.example');
  assert.equal(identityUrlKey('http://host.example/a?x=1#f'), 'http://host.example/a');
  assert.equal(identityUrlKey('https://u:p@host.example/a'), '');
  assert.equal(identityUrlKey('javascript:alert(1)'), '');
  assert.equal(identityUrlKey('not a url'), '');
  assert.equal(identityUrlKey('https://h.example/' + 'a'.repeat(IDENTITY_URL_MAX)), '');
});

test('#5212 the proof verifies for the URL and nonce asked', () => {
  const a = answerFor('https://host.example/seat-3');
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://host.example/seat-3', nowS: T, verify }), key);
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://HOST.example/seat-3/', nowS: T + IDENTITY_AT_SKEW_S, verify }), key, 'the same URL spelled otherwise, 5 minutes on');
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://host.example/seat-3', nowS: T - IDENTITY_AT_SKEW_S, verify }), key);
});

test('#5212 a proof for another URL, another nonce, or more than 5 minutes off is refused', () => {
  const a = answerFor('https://host.example/seat-3');
  const at = (over) => verifyIdentityAt({ ...a, ...over.answer }, { nonce, url: 'https://host.example/seat-3', nowS: T, verify, ...over.ask });
  assert.equal(at({ ask: { url: 'https://host.example/seat-4' } }), null, 'another path on the same host');
  assert.equal(at({ ask: { url: 'https://liar.example/seat-3' } }), null, 'another host');
  assert.equal(at({ ask: { url: 'http://host.example/seat-3' } }), null, 'another scheme');
  assert.equal(at({ ask: { nonce: new Uint8Array(32).fill(1) } }), null, 'another nonce');
  assert.equal(at({ ask: { nowS: T + IDENTITY_AT_SKEW_S + 1 } }), null, 'more than 5 minutes late');
  assert.equal(at({ ask: { nowS: T - IDENTITY_AT_SKEW_S - 1 } }), null, 'more than 5 minutes early');
  // the answer rewritten: the URL, the time or the key changed after signing
  assert.equal(at({ answer: { url: 'https://host.example/seat-4' }, ask: { url: 'https://host.example/seat-4' } }), null);
  assert.equal(at({ answer: { time: T + 1 } }), null);
  assert.equal(at({ answer: { node: toHex(schnorr.getPublicKey(new Uint8Array(32).fill(9))) } }), null);
  assert.equal(at({ answer: { urlSig: undefined } }), null);
  assert.equal(at({ answer: { time: String(T) } }), null, 'time is a number');
  // a proof made by the seat for another nonce, under the asked URL
  assert.equal(verifyIdentityAt(answerFor('https://host.example/seat-3', { n: new Uint8Array(32).fill(1) }), { nonce, url: 'https://host.example/seat-3', nowS: T, verify }), null);
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://host.example/seat-3', nowS: T }), null, 'no verify function, no proof');
  assert.equal(verifyIdentityAt(null, { nonce, url: 'https://host.example/seat-3', nowS: T, verify }), null);
});

test('#5212 two seats under two paths of one host: each proof is bound to its own path', () => {
  const other = new Uint8Array(32).fill(8);
  const a = answerFor('https://host.example/seat-1'), b = answerFor('https://host.example/seat-2', { sk: other });
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://host.example/seat-1', nowS: T, verify }), key);
  assert.equal(verifyIdentityAt(b, { nonce, url: 'https://host.example/seat-2', nowS: T, verify }), toHex(schnorr.getPublicKey(other)));
  assert.equal(verifyIdentityAt(a, { nonce, url: 'https://host.example/seat-2', nowS: T, verify }), null);
  assert.equal(verifyIdentityAt(b, { nonce, url: 'https://host.example/seat-1', nowS: T, verify }), null);
});
