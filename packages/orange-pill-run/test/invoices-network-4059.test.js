// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #4059 (from #3899): create() took only testnet invoices (lntb), so a regtest lnd (lnbcrt) refused every devnet entry. The invoice's prefix
// is now checked against OPR_LN_NETWORK (testnet/testnet4 lntb, signet lntbs, regtest lnbcrt); a mainnet invoice (lnbc) is refused on every
// network, and a network with no test prefix is refused when the invoices are made. A stand-in lncli answers; no lnd is reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lncliInvoices } from '../server/opr-invoices.mjs';

const HASH = 'cd'.repeat(32);
/** A stand-in lncli whose addinvoice answers the given payment request; every call's arguments are kept. */
function fakeLncli(paymentRequest) {
  const dir = mkdtempSync(join(tmpdir(), 'opr-lncli-4059-'));
  const calls = join(dir, 'calls.txt'), lncli = join(dir, 'lncli');
  writeFileSync(lncli, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
if (a.includes('addinvoice')) console.log(JSON.stringify({ r_hash: ${JSON.stringify(HASH)}, payment_request: ${JSON.stringify(paymentRequest)} }));
else console.log('{}');
`);
  chmodSync(lncli, 0o755);
  return { lncli, calls: () => readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}
const make = (network, pr) => { const f = fakeLncli(pr); return { f, inv: lncliInvoices({ lncli: f.lncli, lnd: '/x/lnd|lnd.invalid:1', network }) }; };
const create = (inv) => inv.create({ sats: 100, memo: 'Orange Pill Run 2026-11-23 entry', expirySeconds: 30 });

const PR = { testnet: 'lntb1u1pexample', signet: 'lntbs1u1pexample', regtest: 'lnbcrt1u1pexample', mainnet: 'lnbc1u1pexample' };

test('#4059 a regtest lnd\'s lnbcrt invoice is taken on network regtest', async () => {
  const { f, inv } = make('regtest', PR.regtest);
  assert.deepEqual(await create(inv), { hash: HASH, invoice: PR.regtest });
  assert.ok(f.calls()[0].includes('--network=regtest'));
});

test('#4059 each test network takes its own prefix: testnet and testnet4 lntb, signet lntbs', async () => {
  assert.equal((await create(make('testnet4', PR.testnet).inv)).invoice, PR.testnet);
  assert.equal((await create(make('testnet', PR.testnet).inv)).invoice, PR.testnet);
  assert.equal((await create(make('signet', PR.signet).inv)).invoice, PR.signet);
});

test('#4059 a mainnet invoice (lnbc) is refused on every network', async () => {
  for (const n of ['testnet', 'testnet4', 'signet', 'regtest']) {
    await assert.rejects(create(make(n, PR.mainnet).inv), /no .*invoice/, `lnbc taken on ${n}`);
    await assert.rejects(create(make(n, 'LNBC1U1PEXAMPLE').inv), /no .*invoice/, `upper-case LNBC taken on ${n}`);
  }
});

test('#4059 an invoice of another network than the configured one is refused', async () => {
  const wrong = [['testnet4', PR.signet], ['testnet4', PR.regtest], ['testnet', PR.signet], ['signet', PR.testnet], ['signet', PR.regtest],
    ['regtest', PR.testnet], ['regtest', PR.signet], ['regtest', 'lnbcrtx1u1p'], ['testnet4', 'lntbx1u1p'], ['testnet4', '']];
  for (const [n, pr] of wrong) await assert.rejects(create(make(n, pr).inv), /no .*invoice/, `${pr} taken on ${n}`);
});

test('#4059 a network with no test prefix (mainnet, simnet, unknown) is refused when the invoices are made', () => {
  const { lncli } = fakeLncli(PR.mainnet);
  for (const network of ['mainnet', 'bitcoin', 'simnet', 'testnet5', '', 'regtest --x']) {
    assert.throws(() => lncliInvoices({ lncli, lnd: '/x/lnd|lnd.invalid:1', network }), /network/, `network ${JSON.stringify(network)} taken`);
  }
  assert.ok(lncliInvoices({ lncli, lnd: '/x/lnd|lnd.invalid:1' }), 'the default (testnet4) is taken');
});
