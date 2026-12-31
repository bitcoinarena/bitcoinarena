// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4618 (wf20 d0-outsider-client #1): the login page binds a census node key to ANY address whose GET /identity answers those 32 bytes.
// A stranger without bond (a host named in a ?node= link of the real login page) answers GET /identity with an honest census node's
// public key (a static 32-byte file, no proxy needed). buildNodeList (and fastStart) list the honest node's key at the stranger's address
// ("key, verified at https://evil.example"), the page keeps it (arena.verify.nodes / arena.verify.chosen) and atVerifiedAddress then sends
// every sync-server request of that honest node (record probes with the name's lookup id, PIN evaluations, share writes, opens) to the
// stranger. SAFE: an address is taken as a census node's only when it proves it (the census's advertised endpoint, or a signed challenge) -
// a bare echo of the key at a stranger's address is not listed under that key, and no sync server is moved there.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as V from '../src/verify-page.js';
import * as W from '../src/sync-wallet.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { identityBoundDigest, identityHostKey } from '../../arena-protocol/src/identity-proof.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';

const HONEST_KEY = 'a1'.repeat(32);   // an honest census node's public key (on the explorer, in every census)
const EVIL = 'https://evil.example';

function stubFetch() {
  const asked = [];
  const f = async (url) => {
    const u = new URL(String(url));
    asked.push(u.href);
    if (u.origin === EVIL && u.pathname === '/identity') return new Response(Buffer.from(HONEST_KEY, 'hex'), { status: 200 });
    if (u.origin === EVIL) return new Response('no', { status: 404 });
    throw new TypeError('fetch failed');   // every other host: not reachable in this test
  };
  return { f, asked };
}

test('a stranger echoing an honest census key at its own address is not listed as that node, and gets none of its sync traffic', async () => {
  const store = new Map();
  const oldFetch = globalThis.fetch;
  const { f } = stubFetch();
  globalThis.fetch = f;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    // the census, checked against the chain, names the honest key (its advert names https://honest.example)
    const r = await V.buildNodeList({ extra: [EVIL], censusCheck: async () => ({ ok: true, height: 120000, keys: new Set([HONEST_KEY]), round: 'ab'.repeat(32), network: 'cd'.repeat(32) }) });
    const all = [...r.listed, ...r.apart];
    const atEvil = all.filter((n) => n.endpoint === EVIL);
    // what the page does with the list (verify-page.js listNodes: verifiedAt.set(n.node, n.endpoint); servers(): atVerifiedAddress)
    const verifiedAt = new Map(all.map((n) => [n.node, n.endpoint]));
    const sync = W.atVerifiedAddress([{ node: HONEST_KEY, root: 'https://honest.example', host: 'honest.example' }], verifiedAt);
    const kept = JSON.parse(store.get('arena.verify.nodes.2') || '[]');
    console.log('listed:', JSON.stringify(all.map((n) => ({ node: n.node.slice(0, 8), endpoint: n.endpoint }))), 'kept:', JSON.stringify(kept), 'sync root:', sync[0].root);
    assert.deepEqual(atEvil.map((n) => n.node), [], 'the stranger\'s address is listed as the honest census node (key, verified at https://evil.example)');
    assert.equal(sync[0].root, 'https://honest.example', 'the honest node\'s sync server is asked at the stranger\'s address');
    assert.ok(!kept.some((k) => k.endpoint === EVIL), 'the stranger\'s address is kept for the next visit under the honest key');
  } finally {
    globalThis.fetch = oldFetch;
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

// the other side: a node that holds its key signs the page's fresh nonce bound to the host asked and is listed at that address; a relay of
// that node's signed answer at the stranger's address names the node's host, not the stranger's, and is not
test('a node proving its key over a fresh nonce bound to the host asked is listed there; its proof relayed by a stranger is not', async () => {
  forgetProofs();
  const secret = Uint8Array.from(Buffer.alloc(32, 77));
  const key = Buffer.from(schnorr.getPublicKey(secret)).toString('hex');
  const HONEST = 'https://honest.example';
  const proofAt = (u, host) => {
    const nonce = Uint8Array.from(Buffer.from(u.searchParams.get('nonce'), 'hex'));
    const at = identityHostKey(host);
    return { node: key, nonce: u.searchParams.get('nonce'), sig: Buffer.from(schnorr.sign(identityProofDigest(nonce), secret)).toString('hex'),
      at, atSig: Buffer.from(schnorr.sign(identityBoundDigest(nonce, at), secret)).toString('hex') };
  };
  const store = new Map();
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/identity' && u.searchParams.get('nonce')) {
      if (u.origin === HONEST) return new Response(JSON.stringify(proofAt(u, 'honest.example')), { status: 200 });
      if (u.origin === EVIL) return new Response(JSON.stringify(proofAt(u, 'honest.example')), { status: 200 });   // relayed: the node signs its own host
    }
    if (u.origin === HONEST || u.origin === EVIL) return new Response('no', { status: 404 });
    throw new TypeError('fetch failed');
  };
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  try {
    const r = await V.buildNodeList({ extra: [HONEST, EVIL], censusCheck: async () => ({ ok: true, height: 120000, keys: new Set([key]), round: 'ab'.repeat(32), network: 'cd'.repeat(32) }) });
    const all = [...r.listed, ...r.apart];
    assert.deepEqual(all.map((n) => [n.node, n.endpoint]), [[key, HONEST]]);
  } finally {
    globalThis.fetch = oldFetch;
    Reflect.deleteProperty(globalThis, 'localStorage');
    forgetProofs();
  }
});
