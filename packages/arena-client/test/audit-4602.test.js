// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 a20 d0-page-hosting-1: ONE HOSTILE SEAT CLAIMS THE NEXT RANK'S ADDRESS. The #3977 ruling (comment 12074): "a key whose claimed origin
// proves another key takes nothing from that key". The page's /hosting/ready ask is cached by origin + round only (not by the node key asked
// for), and a failure stands HANDOFF_FAIL_KEEP_MS (30 s). A seat ranked above an honest seat names that seat's address as its own endpoint:
// the page asks the honest origin for the hostile key, gets the honest seat's (correctly signed, but by the honest key) answer, records the
// failure for that origin - and then refuses the honest seat itself "not asked again yet". The honest seat must still host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { handoffHosters, handoffPickHoster, handoffProveAt, handoffReadyAt, handoffForgetAsks } from '../src/handoff.js';
import { forgetProofs } from '../src/seat-identity.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { signHostingReady } from '../../arena-protocol/src/hosting.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const RID = 'ab'.repeat(32), GAME = 'ef'.repeat(32), CLIENT = '12'.repeat(32);
const keys = Array.from({ length: 7 }, (_, i) => { const sk = new Uint8Array(32).fill(i + 1); return { sk, pk: toHex(schnorr.getPublicKey(sk)) }; });
const skOf = new Map(keys.map((k) => [k.pk, k.sk]));
const honest = keys.map((k, i) => ({ node: k.pk, endpoint: `https://node${i}.example` }));
const verify = (sig, m, k) => schnorr.verify(sig, m, k);

// every honest origin answers /identity (bound to its host) and /hosting/ready, signed by its OWN key, whatever key the ask is for
function net() {
  const nodeAt = new Map(honest.map((c) => [new URL(c.endpoint).origin, c.node]));
  const asked = [];
  const fetcher = async (url) => {
    const u = new URL(url); asked.push(`${u.origin}${u.pathname}`);
    const node = nodeAt.get(u.origin), sk = skOf.get(node);
    if (!node) throw new TypeError('fetch failed');
    if (u.pathname === '/identity') {
      const nonce = new Uint8Array(Buffer.from(u.searchParams.get('nonce'), 'hex'));
      const body = { node, sig: toHex(schnorr.sign(new Uint8Array(32), sk)), at: u.host, atSig: toHex(schnorr.sign(identityBoundDigest(nonce, u.host), sk)) };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }
    if (u.pathname === '/hosting/ready') {
      const a = signHostingReady({ node, round: u.searchParams.get('round'), game: GAME, client: CLIENT, nonce: u.searchParams.get('nonce'), time: Math.floor(Date.now() / 1000) }, (d) => schnorr.sign(d, sk));
      return { ok: true, status: 200, text: async () => JSON.stringify(a) };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  return { fetcher, asked };
}

test('audit-4602 (kanban #4602): a hostile rank-1 seat naming rank 2\'s address does not keep the honest rank-2 seat from hosting', async () => {
  forgetProofs(); handoffForgetAsks();
  const ranked = handoffHosters({ roundId: RID, committee: honest });
  const X = ranked[0].node, Y = ranked[1];
  // the hostile seat's advert names the honest rank-2 seat's address (a claim only; it proves nothing there)
  const committee = honest.map((c) => (c.node === X ? { node: X, endpoint: Y.endpoint } : c));
  const hosters = handoffHosters({ roundId: RID, committee });
  assert.equal(hosters[0].node, X); assert.equal(hosters[1].node, Y.node); assert.equal(hosters[0].origin, hosters[1].origin);
  const n = net();
  const got = await handoffPickHoster({ hosters, prove: (o) => handoffProveAt(o, { verify, fetcher: n.fetcher }),
    ready: (h) => handoffReadyAt(h.origin, { round: RID, node: h.node, clients: [CLIENT], verify, fetcher: n.fetcher }) });
  assert.equal(got.ok, true, got.why);
  console.log('passed over:', JSON.stringify(got.passed.map((p) => ({ rank: p.rank, why: p.why }))));
  // SAFE: the honest seat whose origin proves its own key, alone, and that signs ready for this round, hosts - rank 2
  assert.equal(got.hoster.node, Y.node, `the honest rank-2 seat should host; the page went to rank ${got.hoster.rank} instead`);
});
