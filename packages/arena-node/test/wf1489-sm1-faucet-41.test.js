// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1489 sm1-faucet-41 (state machine audit, SM-19 faucet book, refill row): POST /refill reads a payer's answer as "not paid" whenever lncli
// exited (no timeout) without SUCCEEDED - also when the last line it printed was "Payment status: IN_FLIGHT" (the HTLC is out; lncli's stream to
// lnd broke: lnd restarting, the connection reset). With no "already paid"/"in transition" words the refill's pending row is then REMOVED, though
// the payment is in lnd's control tower and settles later. grantPay (the players' door, #2187) parks such a grant in `unsure` unless every payer
// said FAILED; the refill door does not. Invariant (SM-19, #1573/#2130): a paid refill always has its row in book.refills - its day cap counts it.
// The real tools/faucet.mjs, a fake lncli: payinvoice prints IN_FLIGHT and exits 1 (stream broken), trackpayment later says SUCCEEDED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const HASH = 'cd'.repeat(32);

test('#1489 sm1-faucet-41: a refill whose payment went out (IN_FLIGHT, lncli stream broken) keeps its row; once it SUCCEEDED the day cap counts it', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-41-'));
  writeFileSync(join(dir, 'token'), 'refill-token');
  const fake = join(dir, 'lncli');
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2);
if (a.includes('decodepayreq')) { console.log(JSON.stringify({ num_satoshis: '20000', num_msat: '20000000', payment_hash: '${HASH}', destination: 'dest' })); process.exit(0); }
if (a.includes('payinvoice')) { console.log('Payment hash: ${HASH}\\nPayment status: IN_FLIGHT'); console.error('[lncli] rpc error: code = Unavailable desc = error reading from server: EOF'); process.exit(1); }
if (a.includes('trackpayment')) { console.log('Payment hash: ${HASH}\\nPayment status: SUCCEEDED, preimage: ' + 'ab'.repeat(32)); process.exit(0); }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: '02' + '11'.repeat(32) })); process.exit(0); }
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const port = 20000 + Math.floor(Math.random() * 9000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_LNCLI: fake, FAUCET_PAYERS: `${dir}|127.0.0.1:1`, FAUCET_REFILL_TOKEN_FILE: join(dir, 'token'), FAUCET_SWEEP_MS: '400' }, stdio: 'ignore' });
  const book = () => { try { return JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { return {}; } };
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${port}/player`); break; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    const refill = await (await fetch(`http://127.0.0.1:${port}/refill`, { method: 'POST', body: JSON.stringify({ token: 'refill-token', invoice: `lntb200u1p${'q'.repeat(40)}` }) })).json();
    const right = (book().refills || []).filter((r) => r.hash === HASH).length;
    // the sweep runs (every 400 ms here) and reads the payment's final word: SUCCEEDED
    await new Promise((ok) => setTimeout(ok, 2000));
    const after = (book().refills || []).filter((r) => r.hash === HASH);
    console.log('  MEASURED #1489 sm1-faucet-41:', JSON.stringify({ refill, rowsRightAfter: right, rowsAfterSweep: after.length, pending: after.map((r) => !!r.pending) }));
    assert.equal(right, 1, 'the refill row was removed although the payer printed IN_FLIGHT (its HTLC is out): a refill lnd then settles is not counted toward REFILL_DAY_CAP_SATS');
    assert.equal(after.length, 1, 'the payment SUCCEEDED but book.refills holds no row for it');
  } finally { child.kill(); }
});
