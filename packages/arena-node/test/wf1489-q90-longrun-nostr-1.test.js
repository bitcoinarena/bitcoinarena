// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q90 longrun-nostr 1: the zap server (tools/zap-address.mjs, src/zap-address.js) keeps EVERY receipt it ever signed in the
// in-memory `receipts` array for the life of the process - `receipts.push(receipt)` in paid(), never trimmed (the refusal log is a
// ring of ZAP_REFUSED_KEPT, the receipts are not). Each receipt carries the whole zap request as its `description` tag, and the
// request is whatever the stranger signed (any tags/content up to the HTTP header limit). Strangers within every per-window bound
// (ZAP_MINTS_ALL invoices per ZAP_ASKER_WINDOW_S, fresh keys, fresh addresses) paying 1-sat testnet4 zaps make the heap grow by
// ~one request's size per zap, window after window: days of uptime end in an out-of-memory crash of the zap server (every
// honest zap's receipt lost with it while it is down).
// Safe: what the server keeps in memory for past receipts is bounded by a constant, not by its uptime. Here: after four windows of
// strangers' paid zaps (1200 in all, each within the caps), the kept receipts are at most 1000 and hold at most 16 MB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serveZapAddresses, signNostr, ZAP_MINTS_ALL, ZAP_ASKER_WINDOW_S } from '../src/zap-address.js';
import { testInvoice } from './bolt11-fixture.js';

const sha = (s) => new Uint8Array(createHash('sha256').update(s).digest());
const curve = { pointX: (s) => schnorr.getPublicKey(s), signSchnorr: (m, s) => schnorr.sign(m, s), verify: (sig, m, k) => schnorr.verify(sig, m, k) };
const recipient = Buffer.from(schnorr.getPublicKey(schnorr.utils.randomSecretKey())).toString('hex');
const PAD = 'x'.repeat(8000);   // a request's own tag: the stranger's to choose, kept in every receipt
const zapReq = (nowS) => signNostr({ kind: 9734, created_at: nowS, tags: [['p', recipient], ['relays', 'wss://relay.example'], ['amount', '1000'], ['x', PAD]], content: '' },
  { secret: schnorr.utils.randomSecretKey(), curve, nowS });

test('q90-longrun-nostr-1: the zap server keeps a bounded number of past receipts, not one per paid zap since it started', async () => {
  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;
  const z = await serveZapAddresses({ publicHost: 'zap.example', names: ['bob'], secret: schnorr.utils.randomSecretKey(), curve,
    invoice: async ({ amountMsat, descriptionHash }) => { const paymentHash = sha(randomBytes(32));
      return { request: testInvoice({ amountMsat, paymentHash, descriptionHash }), paymentHash: Buffer.from(paymentHash).toString('hex') }; },
    lookup: async () => ({ settled: true, preimage: randomBytes(32).toString('hex'), settledAtS: Math.floor(Date.now() / 1000) }),
    publish: async () => {}, watchMs: 25 });
  try {
    let ip = 0, minted = 0;
    for (let w = 0; w < 4; w++) {
      for (let i = 0; i < ZAP_MINTS_ALL; i++) {
        ip++;
        const url = `http://127.0.0.1:${z.port}/lnurlp/bob/cb?amount=1000&nostr=${encodeURIComponent(JSON.stringify(zapReq(Math.floor(Date.now() / 1000))))}`;
        const j = await (await fetch(url, { headers: { 'x-forwarded-for': `198.18.${(ip >> 8) & 255}.${ip & 255}` } })).json();
        if (j.pr) minted++;
      }
      await new Promise((r) => setTimeout(r, 400));   // the watcher sees every invoice paid
      shift += (ZAP_ASKER_WINDOW_S + 1) * 1000;       // the next window
    }
    for (let k = 0; k < 40 && z.pending.size; k++) await new Promise((r) => setTimeout(r, 50));
    const bytes = z.receipts.reduce((t, r) => t + JSON.stringify(r).length, 0);
    console.log(`  ${minted} zaps minted (each within the caps), ${z.receipts.length} receipts kept in memory, ${(bytes / 1e6).toFixed(1)} MB`);
    assert.equal(minted, 4 * ZAP_MINTS_ALL, 'every zap was within the per-window caps');
    assert.ok(z.receipts.length <= 1000, `${z.receipts.length} receipts kept in memory after ${minted} paid zaps: one per zap since the start, never let go`);
    assert.ok(bytes <= 16e6, `${(bytes / 1e6).toFixed(1)} MB of receipts kept in memory`);
  } finally { Date.now = realNow; await z.close(); }
});
