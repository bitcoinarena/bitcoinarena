// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4385, second half (audit settle-a10-3-1, "also bound renames per site"): one site key signed rename after rename, each 1 ms
// later, and every one was handed on to every seat. A rename dated less than REFERRAL_RENAME_GAP_MS after the name held is still kept (two
// seats that got two names in other orders still end on the same one, #1190) but not handed on: the signer reaches only the seats it posts to.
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
const GAP = 15 * 60000;

test('renames of one site closer than the rename gap are kept but handed on once per gap, not once each (kanban #4385)', async () => {
  const PEERS = 6;
  const a = await seat('g', PEERS);
  try {
    const t0 = Date.now() - 3 * GAP;
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`http://127.0.0.1:${a.d.port}/referral-name`, { method: 'POST', body: rename(i, t0 + i) });
      const j = await r.json();
      assert.equal(r.status, 200);
      assert.equal(j.kept, 'new', `rename ${i} still stands here`);
      assert.equal(j.name, `prog-${i}`);
    }
    await settle();
    console.log(`  10 renames 1 ms apart -> ${a.sent.length} forwards to ${PEERS} peers`);
    assert.equal(a.sent.length, PEERS, 'only the first of ten renames inside one gap is handed on');
    // a rename a full gap after the held one is handed on again
    const r = await fetch(`http://127.0.0.1:${a.d.port}/referral-name`, { method: 'POST', body: rename(10, t0 + 9 + GAP) });
    assert.equal((await r.json()).kept, 'new');
    await settle();
    assert.equal(a.sent.length, 2 * PEERS, 'a rename one gap later is handed on');
  } finally { await a.d.close(); }
});
