// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #4060 (from #3899): #3603 counts a paid run's entry only within 30 s and asks lnd for a 30 s invoice, but create() kept #3248's floor
// (--expiry at least 60), so lnd took payments at 35-60 s that the run no longer counted ("entry not paid", sats taken). Now the service's
// expiry is passed as is, and an invoice still open when its run is marked unpaid is cancelled. A stand-in lncli keeps the invoices; no lnd.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lncliInvoices } from '../server/opr-invoices.mjs';

/** A stand-in lncli with lnd's invoice states in a file: addinvoice (OPEN), lookupinvoice, cancelinvoice (only an OPEN one); pay() settles an
 *  OPEN invoice only, as lnd refuses to pay a cancelled one. Every call's arguments are kept. */
function standInLnd() {
  const dir = mkdtempSync(join(tmpdir(), 'opr-lncli-4060-'));
  const calls = join(dir, 'calls.txt'), book = join(dir, 'invoices.json'), lncli = join(dir, 'lncli');
  writeFileSync(lncli, `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2); fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(a) + '\\n');
const book = fs.existsSync(${JSON.stringify(book)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(book)}, 'utf8')) : {};
const save = () => fs.writeFileSync(${JSON.stringify(book)}, JSON.stringify(book));
const words = a.filter((x) => !x.startsWith('--'));
if (words[0] === 'addinvoice') {
  const hash = require('crypto').randomBytes(32).toString('hex');
  book[hash] = { state: 'OPEN', expiry: Number((a.find((x) => x.startsWith('--expiry=')) || '').slice(9)), amt: Number((a.find((x) => x.startsWith('--amt=')) || '').slice(6)) };
  save(); console.log(JSON.stringify({ r_hash: hash, payment_request: 'lntb1u1p' + hash.slice(0, 40) }));
} else if (words[0] === 'lookupinvoice') {
  const x = book[words[1]]; if (!x) { console.error('unable to locate invoice'); process.exit(1); }
  console.log(JSON.stringify({ state: x.state, amt_paid_msat: x.state === 'SETTLED' ? String(x.amt * 1000) : '0', settle_date: String(x.settle || 0) }));
} else if (words[0] === 'cancelinvoice') {
  const x = book[words[1]]; if (!x || x.state !== 'OPEN') { console.error('invoice not open'); process.exit(1); }
  x.state = 'CANCELED'; save(); console.log('{}');
} else { console.error('unknown command'); process.exit(1); }
`);
  chmodSync(lncli, 0o755);
  const read = () => (existsSync(book) ? JSON.parse(readFileSync(book, 'utf8')) : {});
  return {
    invoices: lncliInvoices({ lncli, lnd: '/x/lnd|lnd.invalid:1', network: 'testnet4' }),
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    book: read,
    pay(invoice, settleMs) {   // a wallet pays: lnd settles an open invoice only
      const b = read(); const h = Object.keys(b).find((k) => invoice.endsWith(k.slice(0, 40)));
      if (!h || b[h].state !== 'OPEN') return false;
      b[h].state = 'SETTLED'; b[h].settle = Math.floor(settleMs / 1000); writeFileSync(book, JSON.stringify(b)); return true;
    },
  };
}
const expiryOf = (call) => call.find((x) => x.startsWith('--expiry='));

test('#4060 create() asks lnd for the service\'s expiry as is - no 60 s floor', async () => {
  const s = standInLnd();
  for (const [given, sent] of [[30, '--expiry=30'], [1, '--expiry=1'], [29.7, '--expiry=29'], [600, '--expiry=600']]) {
    await s.invoices.create({ sats: 100, memo: 'entry', expirySeconds: given });
    assert.equal(expiryOf(s.calls().at(-1)), sent, `expirySeconds ${given}`);
  }
});

test('#4060 no expiry, 0 (lnd\'s default day) or less is refused before lnd is asked', async () => {
  const s = standInLnd();
  for (const bad of [0, 0.5, -30, NaN, undefined, null, 'x']) {
    await assert.rejects(s.invoices.create({ sats: 100, memo: 'entry', expirySeconds: bad }), /expiry/, `expirySeconds ${bad}`);
  }
  assert.deepEqual(s.calls(), []);
});

test('#4060 cancel() is lncli cancelinvoice of the hash; a bad hash is refused', async () => {
  const s = standInLnd();
  const inv = await s.invoices.create({ sats: 100, memo: 'entry', expirySeconds: 30 });
  await s.invoices.cancel(inv.hash);
  assert.deepEqual(s.calls().at(-1).slice(3), ['cancelinvoice', inv.hash]);
  assert.equal((await s.invoices.lookup(inv.hash)).state, 'CANCELED');
  await assert.rejects(s.invoices.cancel('--help'), /no hash/);
});

// The three paid-run cases of this file are retired: test/retired-4061/invoice-expiry-paid-4060.test.js (kanban #4061, ruling 13778 (a): 2.0 is free only,
// the service refuses any entry fee, so a paid run has no path here). They stand there as on 1.9.
