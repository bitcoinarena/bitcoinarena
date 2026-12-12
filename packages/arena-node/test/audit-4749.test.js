// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4749 (wf20 c1-seat-faucet-1): GAP IN #3828 ON THE RESERVE PAYOUT (funding proposal LNURL payout, reserve-payout.js planStands).
// #3828 (RULED 2026-11-28) found that "signed by the address's node key" is no proof the address issued an invoice: on a shared or
// custodial Lightning node (LNbits, NWC make_invoice, any custodial wallet) every account's invoices carry that one key, and any account
// can mint an invoice with any description_hash. The fix (LUD-21 verify, every seat) covers donation sends only; the ruling says other
// sends need their own card. planStands for a passed funding proposal still checks only amount, description hash, gateway/expiry and
// payee == the payee of this seat's own invoice from the address (kanban #1154).
// Attack: ONE guardian seat (the payout's coordinator, its turn) has an account on the same custodial node as the proposal's LNURL. It
// mints an invoice for exactly X sat with the proposal's LUD-06 metadata hash to ITS OWN account and plans the payout on it. Every
// co-signer's checks pass, 5 of 7 sign, the gateway pays the attacker's invoice: the funding payout is stolen from the reserves.
// Safe: a reserve payout is sent only on an invoice the proposal's address itself issued (e.g. LUD-21 verify for its payment hash, as
// #3828 does for donations); an invoice the address never handed out is refused by the co-signers and nothing is paid on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { world, invoiceOf, rand, METADATA, LNURL, PAYEE_SECRET } from './reserve-payout-fixture.js';
import { lnurlClient } from '../src/reserve-payout.js';

test('c1-seat-faucet-1: one coordinating guardian seat pays a funding proposal to its own account on the address\'s shared node', async () => {
  const issuedByAddress = new Set();
  let attackerHash = null;
  let w;
  // seat 0 (the coordinator) plans on an invoice of its own account on the same custodial node: signed by the node's key (PAYEE_SECRET,
  // the key every invoice of that node carries), the address's metadata hash, exactly X sat - but the address never issued it
  const evil = {
    invoiceFor: async (address, msat) => {
      if (address !== LNURL) return { ok: false, why: 'no such address' };
      const pre = rand(32), hash = sha256(pre);
      attackerHash = toHex(hash);
      w.fed.preimages.set(attackerHash, pre);   // the attacker's account reveals its preimage when the gateway pays it
      return { ok: true, invoice: invoiceOf(msat, hash, METADATA, PAYEE_SECRET), paymentHash: attackerHash, metadata: METADATA };
    },
  };
  w = world({ more: (i) => (i === 0 ? evil : {}) });
  // what the address itself hands out (kanban #4749: the fixture's LUD-21 verify proves exactly those)
  for (const h of w.fed.issued.keys()) issuedByAddress.add(h);
  const out = await w.seats[0].api.round({ height: 500 });
  await w.deliver();
  for (const h of w.fed.issued.keys()) issuedByAddress.add(h);
  const paidHashes = w.fed.payments.map((p) => p.hash);
  console.log('  MEASURED c1-seat-faucet-1:', JSON.stringify({ states: out.map((r) => r.state || r.why), submits: w.fed.submits.length,
    payments: w.fed.payments.map((p) => ({ hash: p.hash.slice(0, 16), msat: String(p.msat) })), attackerHash: attackerHash && attackerHash.slice(0, 16),
    paidToAttacker: paidHashes.includes(attackerHash), paidHashIssuedByAddress: paidHashes.every((h) => issuedByAddress.has(h)), payeeAsks: w.fed.payeeAsks }));
  assert.ok(attackerHash, 'the coordinator planned on its own invoice');
  assert.equal(paidHashes.includes(attackerHash), false,
    'the reserves paid a funding proposal\'s X sat to an invoice the proposal\'s address never issued (the coordinating seat\'s own account on the shared node)');
});

// kanban #4749: the attacking seat also names a verify URL on the address's own host - the address does not prove an invoice it never issued
test('kanban #4749: a forged verify URL on the address\'s host proves nothing; nothing is paid', async () => {
  let w;
  const evil = {
    invoiceFor: async (address, msat) => {
      const pre = rand(32), hash = sha256(pre), h = toHex(hash);
      w.fed.preimages.set(h, pre);
      return { ok: true, invoice: invoiceOf(msat, hash, METADATA, PAYEE_SECRET), paymentHash: h, metadata: METADATA, verify: `https://x/verify/${h}` };
    },
    // the attacking seat skips the proof itself: only the co-signers' own checks stand between it and the reserves
    invoiceProof: async () => ({ ok: true }),
  };
  w = world({ more: (i) => (i === 0 ? evil : {}) });
  const out = await w.seats[0].api.round({ height: 500 });
  await w.deliver();
  assert.equal(w.fed.payments.length, 0, 'nothing is paid on an invoice the address never issued');
  assert.equal(w.fed.submits.length, 0);
  assert.notEqual(out[0].state, 'PAID');
});

// kanban #4749: an honest coordinator's proven plan still pays (the fixture's address proves its own invoices)
test('kanban #4749: a plan on the address\'s own proven invoice is paid', async () => {
  const w = world();
  const out = await w.seats[0].api.round({ height: 500 });
  await w.deliver();
  assert.equal(out[0].state, 'PAID');
  assert.equal(w.fed.payments.length, 1);
  assert.ok(w.fed.issued.has(w.fed.payments[0].hash));
});

// kanban #4749: the seat's own LNURL client - the verify URL https on the endpoint's host, fetched with no redirect, the same pr and hash
test('kanban #4749: lnurlClient.invoiceProof checks host, status, pr and payment hash', async () => {
  const hash = sha256(rand(32)), h = toHex(hash), pr = invoiceOf(70000000n, hash, METADATA);
  const other = invoiceOf(70000000n, sha256(rand(32)), METADATA);
  const answers = new Map([
    ['https://pay.example/v/ok', { status: 'OK', settled: false, pr }],
    ['https://pay.example/v/other', { status: 'OK', settled: false, pr: other }],
    ['https://pay.example/v/err', { status: 'ERROR', reason: 'Not found' }],
  ]);
  const asked = [];
  const fetch = async (u, o) => { asked.push([u, o && o.redirect]);
    if (String(u).endsWith('/v/redirect')) return new Response('', { status: 302, headers: { location: 'https://evil.example/' } });
    return new Response(JSON.stringify(answers.get(String(u)) || { status: 'ERROR' }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const c = lnurlClient({ fetch, localHosts: ['pay.example'] });
  const proof = (verify, invoice = pr, paymentHash = h) => c.invoiceProof({ lnurl: 'alice@pay.example', verify, invoice, paymentHash });
  assert.equal((await proof('https://pay.example/v/ok')).ok, true);
  assert.equal((await proof('https://pay.example/v/other')).ok, false);
  assert.equal((await proof('https://pay.example/v/err')).ok, false);
  assert.equal((await proof('https://pay.example/v/redirect')).ok, false);
  assert.equal((await proof('https://evil.example/v/ok')).ok, false, 'another host');
  assert.equal((await proof('http://pay.example/v/ok')).ok, false, 'not https');
  assert.equal((await proof(undefined)).ok, false, 'no verify');
  assert.equal((await proof('https://pay.example/v/ok', pr, toHex(sha256(rand(32))))).ok, false, 'another payment hash');
  assert.ok(asked.every(([, r]) => r === 'error'), 'no redirect is followed');
  assert.ok(!asked.some(([u]) => u.includes('evil')), 'a verify URL on another host is never fetched');
});
