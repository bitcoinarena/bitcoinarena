// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Audit settle a10 round 3, finding 1 (P5, gap in #1927): POST /referral-name hands every 'new' record on to every network seat, and
// a seat that receives such a hand-on hands it on again - the door neither marks its own forward nor skips a forwarded one, unlike
// POST /donation-ballot and POST /funding (x-arena-forwarded). #1927 bounded only how many NEW site keys a seat keeps (256 unearned);
// a rename of a kept site is still 'new' every time (later atMs), with no bound. So a stranger with ONE site key (one of the 256
// slots, or any site that earned a fee) signs rename after rename (atMs +1 ms each, all within the 10-minute look-ahead) and posts
// each to one seat: that seat forwards it to its N-1 peers, each of them finds it new and forwards it to its own N-1 peers again -
// (N-1) + (N-1)^2 seat-to-seat POSTs, each a BIP-340 verify and a store write, per single stranger request.
//
// SAFE BEHAVIOUR asserted here: a record a seat received as another seat's hand-on (exactly the request the first seat sends) is
// not handed on again. On BASE the second seat forwards every one of them to all its peers, so the assertion fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { opts } from './window-fixture.js';
import { HOSTED } from './plugins/hosted.js';
import { encodeReferralName, referralNameId } from '../../arena-protocol/src/referral-name.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const SITE_SECRET = new Uint8Array(32).fill(0x37);
const site = Uint8Array.from([0x02, ...schnorr.getPublicKey(SITE_SECRET)]);
const rename = (i, atMs) => {
  const r = { site, name: `prog-${i}`, atMs: BigInt(atMs) };
  return JSON.stringify({ record: toHex(encodeReferralName(r)), signature: toHex(schnorr.sign(referralNameId(r), SITE_SECRET)) });
};

// one seat with `n` peers; every outbound seat-to-seat request is recorded, none reaches a network
async function seat(name, n) {
  const peers = Array.from({ length: n }, (_, k) => `http://127.0.0.1:${9100 + k}/${name}-peer-${k}`);
  const sent = [];
  const seasonFetch = async (u, o = {}) => {
    if (String(u).endsWith('/referral-name')) {
      sent.push({ url: String(u), method: o.method, headers: { ...(o.headers || {}) }, body: o.body });
      return new Response(JSON.stringify({ ok: true, kept: 'held' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('not here', { status: 404 });
  };
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers, seasonFetch, ...opts });
  return { d, sent, peers };
}

const settle = () => new Promise((r) => setTimeout(r, 150));

test('a referral name handed on by another seat is not handed on again: one stranger rename costs no N^2 fan-out (gap in #1927)', async () => {
  const PEERS = 6, RENAMES = 10;
  const first = await seat('s', PEERS);
  const second = await seat('t', PEERS);
  try {
    const GAP = 15 * 60000, t0 = Date.now() - 11 * GAP;   // #4385: renames one rename gap apart, each handed on
    // the stranger: one site key, RENAMES renames of it posted to the first seat, each 1 ms later than the last
    for (let i = 0; i < RENAMES; i++) {
      const r = await fetch(`http://127.0.0.1:${first.d.port}/referral-name`, { method: 'POST', body: rename(i, t0 + i * GAP) });
      const j = await r.json();
      assert.equal(r.status, 200);
      assert.equal(j.kept, 'new', `rename ${i} of one kept site is new each time (no bound after #1927)`);
    }
    await settle();
    const handedOn = first.sent.filter((x) => x.url.startsWith(first.peers[0]));
    console.log(`  first seat: ${RENAMES} stranger POSTs -> ${first.sent.length} forwards to its ${PEERS} peers`);
    assert.equal(handedOn.length, RENAMES, 'the first seat hands each rename on to each peer (the gossip itself is by design)');

    // the second seat receives exactly what the first one sent a peer - its method, headers and body
    for (const x of handedOn) {
      const r = await fetch(`http://127.0.0.1:${second.d.port}/referral-name`, { method: x.method || 'POST', headers: x.headers, body: x.body });
      assert.equal(r.status, 200);
    }
    await settle();
    console.log(`  second seat: ${handedOn.length} hand-ons received -> ${second.sent.length} forwarded again to its ${PEERS} peers`);
    console.log(`  network of ${PEERS + 1} seats: ~${RENAMES * (PEERS + PEERS * PEERS)} seat-to-seat POSTs for ${RENAMES} stranger requests`);
    assert.equal(second.sent.length, 0,
      `a seat handed ${handedOn.length} records by another seat forwarded them ${second.sent.length} times again: every receiving seat re-gossips, (N-1)^2 per stranger rename`);
  } finally { await first.d.close(); await second.d.close(); }
});
