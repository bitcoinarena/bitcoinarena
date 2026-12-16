// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// audit faucet r3 (a9-3-2): GAP IN #3299 / #2755 - POST /player STILL READS EVERY INVOICE INSIDE THE PLAYERS' QUEUE, BEFORE ANY CHECK.
// #3299 took the payinvoice out of one(), and #2755 / #2664 put the installer door's checks before its RPC. But POST /player runs grant() inside
// one(), and grant()'s first step is decodeAny(invoice): an `lncli decodepayreq` per payer (#3893: every payer is asked in turn until one reads it),
// before the book, the account's welcome, the caller's caps or the hash are looked at. Any text of the shape lntb + 20 letters is enough, so a stranger
// (one IPv4 address, no account, no Lightning node) posts junk invoices in a loop: each costs N lncli runs in the one queue every welcome, e-cash
// welcome, top-up and installer payout waits in. A real lncli run (a Go binary start plus a gRPC call) is ~100 ms, so ~225 junk posts per 45 s with two
// payers keep every honest welcome past the page's wait, and the faucet drops it ('the page stopped waiting').
// The real tools/faucet.mjs against a fake lncli whose decodepayreq takes 100 ms; the page's wait is 3000 ms here.
// SAFE BEHAVIOUR asserted: an honest welcome from another network is answered within the page's wait while one stranger posts junk invoices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');

test('audit faucet a9-3-2: a stranger\'s junk invoices do not hold an honest welcome past the page\'s wait', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faucet-a9-3-2-'));
  const fake = join(dir, 'lncli'), calls = join(dir, 'calls.txt');
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), inv = a[a.length - 1];
const hash = require('crypto').createHash('sha256').update(inv).digest('hex');
if (a.includes('decodepayreq')) { require('fs').appendFileSync(${JSON.stringify(calls)}, 'd\\n');
  setTimeout(() => { if (inv.includes('junk')) { console.error('[lncli] rpc error: invalid bech32 string'); process.exit(1); }
    console.log(JSON.stringify({ num_satoshis: '3000', num_msat: '3000000', payment_hash: hash, destination: '02' + 'aa'.repeat(32) })); process.exit(0); }, 100); return; }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: '03' + 'bb'.repeat(32) })); process.exit(0); }
if (a.includes('payinvoice')) { console.log('Payment hash: ' + hash + '\\nPayment status: SUCCEEDED, preimage: ' + 'cd'.repeat(32)); process.exit(0); }
if (a.includes('trackpayment')) { console.log('Payment status: SUCCEEDED'); process.exit(0); }
if (a.includes('listpayments')) { console.log(JSON.stringify({ payments: [] })); process.exit(0); }
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: fake,
    FAUCET_PAYERS: `${dir}/a|127.0.0.1:1,${dir}/b|127.0.0.1:2`, FAUCET_PAY_WAIT_MS: '1000', FAUCET_SWEEP_MS: '600000' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/player`;
  const post = (ip, body, signal) => fetch(base, { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body), signal }).then((r) => r.json());
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(base); break; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    // THE STRANGER: 30 junk "invoices" from one IPv4 address, one made-up account - no node, no invoice, nothing booked
    const junk = [];
    for (let i = 0; i < 30; i++) junk.push(post('203.0.113.7', { kind: 'welcome', account: 'ee'.repeat(32), invoice: `lntb1junk${String(i).padStart(4, '0')}${'q'.repeat(30)}` }).catch((e) => ({ ok: false, why: e.message })));
    await new Promise((ok) => setTimeout(ok, 150));
    const t0 = Date.now();
    let honest;
    try { honest = await post('198.51.100.9', { kind: 'welcome', account: 'ab'.repeat(32), invoice: `lntb30u1pgood${'q'.repeat(30)}` }, AbortSignal.timeout(3000)); }
    catch (e) { honest = { ok: false, why: `the page stopped waiting after ${Date.now() - t0} ms (${e.name})` }; }
    const strangers = await Promise.all(junk);
    const decodes = existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0;
    console.log(`  MEASURED a9-3-2: junk answers ${JSON.stringify([...new Set(strangers.map((x) => x.why))])}; lncli decodepayreq runs ${decodes}; honest welcome: ${JSON.stringify(honest)}`);
    assert.equal(honest.ok, true, `the honest welcome must be answered within the page's wait, got: ${honest.why}`);
  } finally { child.kill(); }
});
