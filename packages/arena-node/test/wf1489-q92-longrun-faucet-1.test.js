// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q92-longrun-faucet-1: an open zap whose invoice the node no longer knows (lnd's invoice GC of expired/canceled invoices,
// a node restored or replaced under the same ZAP_STATE file) makes every lookup throw - and watch() then `continue`s before the
// expiry check, so the zap stays in the book (and in the state file) for good. Its payer's ZAP_PENDING_PER_PAYER slots stay taken:
// that key can never zap this address again, and every watch pass forks one lncli per dead entry forever.
// SAFE BEHAVIOUR: an entry whose invoice expired leaves the book whatever its lookup answers (an expired invoice can no longer be paid).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { zapRequestTemplate } from '../../arena-protocol/src/zap.js';
import { serveZapAddresses, signNostr, ZAP_PENDING_PER_PAYER } from '../src/zap-address.js';
import { testInvoice } from './bolt11-fixture.js';

const hex = (b) => Buffer.from(b).toString('hex');
const sha = (s) => new Uint8Array(createHash('sha256').update(s).digest());
const curve = { pointX: (s) => schnorr.getPublicKey(s), signSchnorr: (m, s) => schnorr.sign(m, s), verify: (sig, m, k) => schnorr.verify(sig, m, k) };
const keyPair = () => { const secret = schnorr.utils.randomSecretKey(); return { secret, pubkey: hex(schnorr.getPublicKey(secret)) }; };

test('q92-1: zaps whose invoices expired leave the book even when the node no longer knows the invoice; the payer may zap again', { timeout: 60000 }, async () => {
  const forgotten = new Set();   // invoices the node no longer has (GC of expired invoices / a restored node)
  let lookups = 0;
  const invoice = async ({ amountMsat, descriptionHash }) => {
    const paymentHash = sha(randomBytes(32));
    return { request: testInvoice({ amountMsat, paymentHash, descriptionHash }), paymentHash: hex(paymentHash) };
  };
  const z = await serveZapAddresses({ port: 0, publicHost: 'zap.example', names: ['bob'], secret: keyPair().secret, curve, invoice,
    expiryS: 1, watchMs: 3600000, allowPrivateRelays: true,
    lookup: async ({ paymentHash }) => { lookups++; if (forgotten.has(paymentHash)) throw new Error('unable to locate invoice'); return { settled: false }; },
    publish: async () => {} });
  const payer = keyPair(), to = keyPair().pubkey;
  const ask = async (n) => {
    const request = signNostr(zapRequestTemplate({ recipient: to, amountMsat: 1000n, relays: ['wss://relay.example'], comment: `n${n}` }), { secret: payer.secret, curve });
    return (await fetch(`http://127.0.0.1:${z.port}/lnurlp/bob/cb?amount=1000&nostr=${encodeURIComponent(JSON.stringify(request))}`)).json();
  };
  try {
    for (let i = 0; i < ZAP_PENDING_PER_PAYER; i++) { const a = await ask(i); assert.ok(a.pr, JSON.stringify(a)); }
    for (const h of z.pending.keys()) forgotten.add(h);   // the node forgets them (its invoice GC; a restored node)
    await new Promise((r) => setTimeout(r, 2600));       // every invoice is past its expiry
    for (let pass = 0; pass < 3; pass++) await z.watch();
    const left = z.pending.size;   // kanban #4242: counted before the next zap, which is open (pending) itself
    const again = await ask('later');
    console.log(`  FACTS: pending ${left} (all expired), lookups ${lookups}, the payer's next zap: ${JSON.stringify(again)}`);
    assert.equal(left, 0, `${left} expired zaps are still in the book after 3 watch passes`);
    assert.ok(again.pr, `the payer is refused for good: ${JSON.stringify(again)}`);
  } finally { await z.close(); }
});
