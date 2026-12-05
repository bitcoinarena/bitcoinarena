// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1489 sm1-faucet-51 (state machine audit, SM-19 faucet book, `unsure`): a welcome parked in `unsure` leaves it only by the sweep - rebooked on
// SUCCEEDED, forgotten on every payer FAILED/NONE, or forgotten when "no IN_FLIGHT after 24 h". That last rule reads NO ANSWER as no IN_FLIGHT: a
// payer whose lnd is down (lncli: "rpc error: code = Unavailable ... connection refused") answers null, and after 24 h the row is forgotten while lnd
// still holds the payment. #1926 says a payer that gives no answer leaves the row as it is ("never removed on another lnd's word"); here its silence
// removes it. The account's next welcome is paid at once; lnd comes back, the first payment SUCCEEDED (an HTLC settled downstream while lnd was
// down) and the sweep no longer has the row to rebook: two welcomes for one account, the second never refused.
// Invariant (SM-19, #1628/#1834): an account is never paid two welcomes; an unsure welcome blocks another until a payer gave its FINAL word.
// The real tools/faucet.mjs, a fake lncli: trackpayment fails with Unavailable while spec.down, later says SUCCEEDED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const h = (s) => createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ACCOUNT = 'cd'.repeat(32);
const INV1 = `lntb30u1p${'q'.repeat(40)}`, INV2 = `lntb30u1p${'z'.repeat(40)}`;

test('#4099 (sm1-faucet-51): an unsure welcome whose payer is down for 24 h is not forgotten; no second welcome is paid', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-51-'));
  const spec = join(dir, 'spec.json'), paysLog = join(dir, 'pays.log'), fake = join(dir, 'lncli');
  writeFileSync(spec, JSON.stringify({ down: true }));
  writeFileSync(fake, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), spec = JSON.parse(fs.readFileSync(${JSON.stringify(spec)}, 'utf8'));
const hash = (s) => require('crypto').createHash('sha256').update(s).digest('hex');
const inv = a.find((x) => x.startsWith('lntb')) || '';
if (a.includes('decodepayreq')) { console.log(JSON.stringify({ num_satoshis: '3000', num_msat: '3000000', payment_hash: hash(inv), destination: 'dest' })); process.exit(0); }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: 'payer' })); process.exit(0); }
if (a.includes('payinvoice')) { fs.appendFileSync(${JSON.stringify(paysLog)}, hash(inv) + '\\n'); console.log('Payment hash: ' + hash(inv) + '\\nPayment status: SUCCEEDED, preimage: ' + '00'.repeat(32)); process.exit(0); }
if (a.includes('trackpayment')) {
  const hh = a[a.indexOf('trackpayment') + 1];
  if (spec.down) { console.error('[lncli] rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp 127.0.0.1:10009: connect: connection refused"'); process.exit(1); }
  console.log('Payment hash:   ' + hh); console.log('Payment status: SUCCEEDED, preimage: ' + '00'.repeat(32)); process.exit(0);
}
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const payerEntry = `${dir}|127.0.0.1:1`;
  // the faucet's book as #2187/#1421 left it: the first welcome (INV1) timed out at its payer and was parked in `unsure` 25 h ago
  const removedMs = Date.now() - 25 * 3600 * 1000;
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ paid: [], players: [], refills: [],
    unsure: [{ account: ACCOUNT, kind: 'welcome', ip: '198.51.100.7', sats: 3000, atMs: removedMs - 60000, hash: h(INV1), payers: [0], payerIds: [payerEntry], removedMs }] }));
  const port = 20000 + Math.floor(Math.random() * 9000);
  const env = { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: fake, FAUCET_PAYERS: payerEntry,
    FAUCET_PAY_WAIT_MS: '2000', FAUCET_PAY_SETTLE_MS: '1000', FAUCET_PAY_POLL_MS: '200', FAUCET_SWEEP_MS: '400' };
  const child = spawn(process.execPath, [FAUCET], { stdio: 'ignore', env });
  const book = () => JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8'));
  const unsureOf = () => (book().unsure || []).filter((u) => u.account === ACCOUNT && u.kind === 'welcome').length;
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(`http://127.0.0.1:${port}/player`); break; } catch { await sleep(100); } }
    await sleep(2500);   // a few sweeps while the payer's lnd is down
    const afterDownSweeps = unsureOf();
    const second = await (await fetch(`http://127.0.0.1:${port}/player`, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.7' },
      body: JSON.stringify({ kind: 'welcome', account: ACCOUNT, invoice: INV2 }) })).json();
    writeFileSync(spec, JSON.stringify({ down: false }));   // lnd is back: the first payment SUCCEEDED
    await sleep(2500);
    const welcomes = (book().players || []).filter((p) => p.account === ACCOUNT && p.kind === 'welcome');
    const paidHashes = (() => { try { return readFileSync(paysLog, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } })();
    const facts = { afterDownSweeps, second: second.ok ? 'paid' : second.why, secondPaidByFaucet: paidHashes.includes(h(INV2)), firstSucceededAtLnd: true,
      welcomesBooked: welcomes.map((w) => w.hash.slice(0, 8)), unsureLeft: unsureOf() };
    console.log('  FACTS sm1-faucet-51:', JSON.stringify(facts));
    assert.equal(afterDownSweeps, 1, 'the unsure welcome was forgotten although its only payer gave no answer (lnd down), not FAILED or NONE');
    assert.notEqual(facts.second, 'paid', 'a second welcome was paid while the first payment was still held by the payer\'s lnd');
  } finally { child.kill(); await new Promise((ok) => child.once('exit', ok)); }
});
