// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #5212 (the #3751 ruling of 2026-12-16, rule 2, step a - the seat side): GET /identity?nonce=&url= signs the URL asked with the
// seat's clock (arena-protocol identity-proof.js identityAtDigest) when the URL's host is the Host the ask came in by. Without url, or
// without a nonce, the answer is what it was. Two seats behind one host under two paths (the live layout: a proxy that strips the mount
// path and keeps the Host) give proofs bound to their own path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve, identityProofDigest } from '../src/server.js';
import { openStore } from '../src/store.js';
import { opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { identityBoundDigest, verifyIdentityAt } from '../../arena-protocol/src/identity-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);
// node:http, so the test names the Host header itself (fetch does not let a caller set it)
const ask = (port, path, headers = {}) => new Promise((ok, fail) => {
  const r = request({ host: '127.0.0.1', port, path, headers }, (res) => {
    const parts = []; res.on('data', (c) => parts.push(c));
    res.on('end', () => { const raw = Buffer.concat(parts); ok({ status: res.statusCode, raw, body: raw.toString('utf8') }); });
  });
  r.on('error', fail); r.end();
});
const freshNonce = () => { const n = new Uint8Array(32); globalThis.crypto.getRandomValues(n); return n; };
const q = (nonce, url) => `/identity?nonce=${toHex(nonce)}${url === undefined ? '' : `&url=${encodeURIComponent(url)}`}`;

test('#5212 GET /identity?nonce=&url= proves the key at the URL asked; another URL, nonce or time is refused', async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const key = toHex(d.round.pubkey);
    const nonce = freshNonce(), url = 'https://seat-3.example/arena';
    const r = await ask(d.port, q(nonce, url), { host: 'Seat-3.Example' });
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.equal(j.url, 'https://seat-3.example/arena');
    assert.ok(Math.abs(j.time - Math.floor(Date.now() / 1000)) <= 5, 'the seat signs its own clock');
    assert.equal(verifyIdentityAt(j, { nonce, url, verify }), key);
    assert.equal(verifyIdentityAt(j, { nonce, url: 'https://seat-3.example/other', verify }), null, 'another URL');
    assert.equal(verifyIdentityAt(j, { nonce: freshNonce(), url, verify }), null, 'another nonce');
    assert.equal(verifyIdentityAt(j, { nonce, url, verify, nowS: j.time + 301 }), null, 'more than 5 minutes off');
    // today's fields stay beside it
    assert.equal(schnorr.verify(fromHex(j.sig), identityProofDigest(nonce), fromHex(key)), true);
    assert.equal(schnorr.verify(fromHex(j.atSig), identityBoundDigest(nonce, 'seat-3.example'), fromHex(key)), true);
    // a default port in the Host is the same host
    const p443 = JSON.parse((await ask(d.port, q(nonce, url), { host: 'seat-3.example:443' })).body);
    assert.equal(verifyIdentityAt(p443, { nonce, url, verify }), key);
  } finally { await d.close(); }
});

test('#5212 a URL on another host than the ask came in by is not signed; old askers get the old answers', async () => {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  try {
    const key = toHex(d.round.pubkey);
    const nonce = freshNonce();
    // a relay on its own host passing the ask on by the seat's name: the Host is the seat's, so the relay's URL is refused
    const relayed = JSON.parse((await ask(d.port, q(nonce, 'https://liar.example/a'), { host: 'seat-3.example', 'x-forwarded-host': 'liar.example' })).body);
    assert.equal(relayed.urlSig, undefined);
    assert.match(relayed.urlRefused, /another host/);
    assert.equal(verifyIdentityAt(relayed, { nonce, url: 'https://liar.example/a', verify }), null);
    const bad = JSON.parse((await ask(d.port, q(nonce, 'ftp://seat-3.example/a'), { host: 'seat-3.example' })).body);
    assert.equal(bad.urlSig, undefined);
    assert.match(bad.urlRefused, /http\(s\) URL/);
    // a nonce without url: exactly the fields of before (#2982/#3800)
    const old = JSON.parse((await ask(d.port, q(nonce), { host: 'seat-3.example' })).body);
    assert.deepEqual(Object.keys(old).sort(), ['at', 'atSig', 'node', 'nonce', 'sig']);
    // no nonce: the bare 32-byte key, as before
    const bare = await ask(d.port, '/identity', { host: 'seat-3.example' });
    assert.deepEqual([bare.status, bare.raw.length, toHex(new Uint8Array(bare.raw))], [200, 32, key]);
    const bareUrl = await ask(d.port, `/identity?url=${encodeURIComponent('https://seat-3.example')}`, { host: 'seat-3.example' });
    assert.deepEqual([bareUrl.status, toHex(new Uint8Array(bareUrl.raw))], [200, key], 'url without a nonce: the bare key');
  } finally { await d.close(); }
});

test('#5212 two seats on one host under two paths (a proxy strips the mount, keeps the Host): each proof is bound to its own path', async () => {
  const a = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  const b = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts });
  // the live layout's proxy, in small: /seat-a/... -> seat a's /..., /seat-b/... -> seat b's /..., headers as they came
  const mounts = { '/seat-a': a.port, '/seat-b': b.port };
  const proxy = createServer((req, res) => {
    const m = Object.keys(mounts).find((k) => req.url === k || req.url.startsWith(k + '/') || req.url.startsWith(k + '?'));
    if (!m) { res.writeHead(404); return res.end(); }
    const up = request({ host: '127.0.0.1', port: mounts[m], method: req.method, path: req.url.slice(m.length) || '/', headers: req.headers }, (u) => {
      res.writeHead(u.statusCode, u.headers); u.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));
  const pp = proxy.address().port;
  try {
    const keyA = toHex(a.round.pubkey), keyB = toHex(b.round.pubkey);
    assert.notEqual(keyA, keyB);
    const host = { host: 'one-host.example' };
    const nA = freshNonce(), nB = freshNonce();
    const urlA = 'https://one-host.example/seat-a', urlB = 'https://one-host.example/seat-b';
    const pa = JSON.parse((await ask(pp, '/seat-a' + q(nA, urlA), host)).body);
    const pb = JSON.parse((await ask(pp, '/seat-b' + q(nB, urlB), host)).body);
    assert.equal(verifyIdentityAt(pa, { nonce: nA, url: urlA, verify }), keyA);
    assert.equal(verifyIdentityAt(pb, { nonce: nB, url: urlB, verify }), keyB);
    // a proof of one path does not stand for the other
    assert.equal(verifyIdentityAt(pa, { nonce: nA, url: urlB, verify }), null);
    assert.equal(verifyIdentityAt(pb, { nonce: nB, url: urlA, verify }), null);
    // the same nonce asked at both paths: still two keys, each at its own path
    const n = freshNonce();
    const qa = JSON.parse((await ask(pp, '/seat-a' + q(n, urlA), host)).body), qb = JSON.parse((await ask(pp, '/seat-b' + q(n, urlB), host)).body);
    assert.deepEqual([verifyIdentityAt(qa, { nonce: n, url: urlA, verify }), verifyIdentityAt(qb, { nonce: n, url: urlB, verify })], [keyA, keyB]);
  } finally {
    await new Promise((ok) => proxy.close(ok));
    await a.close(); await b.close();
  }
});
