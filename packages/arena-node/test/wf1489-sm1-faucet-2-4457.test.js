// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1489 sm1-faucet-2 (state machine audit, SM-19 faucet book, several writers - the #1573 invariant): grant() reads the book, then
// (#4336, 12-05) awaits payersFor(dest) - an lncli getinfo per payer whose key is not known yet (a payer down answers nothing, so it is asked
// again on every grant, up to lncli's 20 s) - and then saves THAT book with its pending row. POST /refill runs outside the players' queue: a refill
// booked and paid during that await is wiped by the stale save (JSON book, the default). Invariant (SM-19 #1573): a paid refill always has its
// row in book.refills (its day cap counts it). The real tools/faucet.mjs, a fake lncli whose getinfo is slow and gives no key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { faucetFixture, until } from './faucet-fixture.js';

const WH = 'a1'.repeat(32), RH = 'b2'.repeat(32);

test('#1489 sm1-faucet-2: a refill paid while a welcome waits on payersFor keeps its row in book.refills', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-2-'));
  writeFileSync(join(dir, 'token'), 'refill-token');
  const fake = join(dir, 'lncli');
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), inv = a[a.length - 1];
if (a.includes('decodepayreq')) { const w = inv.includes('welcome'); console.log(JSON.stringify(w ? { num_satoshis: '3000', num_msat: '3000000', payment_hash: '${WH}', destination: '02${'44'.repeat(32)}' } : { num_satoshis: '20000', num_msat: '20000000', payment_hash: '${RH}', destination: '02${'55'.repeat(32)}' })); process.exit(0); }
if (a.includes('getinfo')) { require('fs').writeFileSync(${JSON.stringify(join(dir, 'asked-key'))}, ''); setTimeout(() => process.exit(1), 2500); }
else if (a.includes('payinvoice')) { console.log('Payment status: SUCCEEDED'); process.exit(0); }
else if (a.includes('trackpayment')) { console.log('Payment status: SUCCEEDED'); process.exit(0); }
else { console.log('{}'); }
`);
  chmodSync(fake, 0o755);
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_LNCLI: fake, FAUCET_PAYERS: `${dir}|127.0.0.1:1`, FAUCET_REFILL_TOKEN_FILE: join(dir, 'token'), FAUCET_SWEEP_MS: '3600000', FAUCET_FEEDBACK_DB: join(dir, 'fb.db') }, { clock: true, lncli: true });
  const book = () => { try { return JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { return {}; } };
  try {
    const welcome = fetch(`${child.url}/player`, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.7' },
      body: JSON.stringify({ kind: 'welcome', account: 'ef'.repeat(32), invoice: `lntb30u1pwelcome${'q'.repeat(40)}` }) }).then((r) => r.json());
    // the grant has read the book and waits on getinfo
    await until('the grant\'s getinfo', () => existsSync(join(dir, 'asked-key')), () => child.pass(10));
    const refill = await (await fetch(`${child.url}/refill`, { method: 'POST', body: JSON.stringify({ token: 'refill-token', invoice: `lntb200u1prefill${'q'.repeat(40)}` }) })).json();
    const rowsAfterRefill = (book().refills || []).filter((r) => r.hash === RH).length;
    const w = await child.during(welcome);
    const b = book();
    const rows = (b.refills || []).filter((r) => r.hash === RH);
    console.log('  MEASURED #1489 sm1-faucet-2:', JSON.stringify({ refill, rowsAfterRefill, welcome: w, refillRowsAfterWelcome: rows.length, players: (b.players || []).length }));
    assert.equal(refill.ok, true, 'the refill was paid');
    assert.equal(rows.length, 1, 'the refill was paid (SUCCEEDED) but its row is gone from book.refills: the welcome\'s stale save wiped it, the day cap no longer counts it');
  } finally { child.close(); }
});
