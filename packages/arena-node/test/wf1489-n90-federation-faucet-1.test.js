// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90-federation-faucet-1 (angle: a Lightning node that answers LATE). The players' faucet (tools/faucet.mjs POST /player) pays any
// lntb invoice a stranger posts, through FAUCET_PAYERS - the federation gateways' own lnd nodes ("payer a is gateway a's lnd", #1381). A
// stranger's own node (the invoice's destination, acting as its gateway) makes hold invoices and never settles nor fails the HTLCs: every
// grant is answered { ok, pending } and the next one is paid at once. Nothing bounds how many of the faucet's payments may hang in flight
// (UNSURE_CAP bounds only the timed-out `unsure` rows, #2132; pending in-flight rows have no cap) - so one stranger holds hundreds of HTLCs
// on the gateways' channels (483 slots a channel) and their liquidity for the HTLCs' whole CLTV, and honest players' deposits and
// withdrawals through those gateways (and every welcome) fail meanwhile.
// Safe behaviour: once payments to one destination hang in flight, the faucet stops sending it more (or caps payments in flight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');

test('n90-1: a stranger\'s node that holds every HTLC is paid again and again - no bound on the faucet\'s payments in flight', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-n90-1-'));
  const fake = join(dir, 'lncli');
  // decodepayreq: a welcome of 3000 sat to the stranger's node, the hash from the invoice text (each invoice its own hash);
  // payinvoice: the HTLC goes out and the stranger's node holds it (IN_FLIGHT, never final); trackpayment/listpayments: still IN_FLIGHT
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), inv = a[a.length - 1];
const h = require('crypto').createHash('sha256').update(inv).digest('hex');
if (a.includes('decodepayreq')) { console.log(JSON.stringify({ num_satoshis: '3000', num_msat: '3000000', payment_hash: h, destination: '02' + 'ee'.repeat(32) })); process.exit(0); }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: '03' + 'aa'.repeat(32) })); process.exit(0); }
if (a.includes('payinvoice')) { require('fs').appendFileSync(${JSON.stringify(join(dir, 'pays.log'))}, h + '\\n'); console.log('Payment status: IN_FLIGHT'); setTimeout(() => process.exit(0), 60000); return; }
if (a.includes('trackpayment')) { console.log('Payment status: IN_FLIGHT'); setTimeout(() => process.exit(0), 60000); return; }
if (a.includes('listpayments')) { console.log(JSON.stringify({ payments: [] })); process.exit(0); }
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const port = 20000 + Math.floor(Math.random() * 10000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: fake,
    FAUCET_PAYERS: `${dir}|127.0.0.1:1`, FAUCET_PAY_WAIT_MS: '400', FAUCET_PAY_SETTLE_MS: '400', FAUCET_PAY_POLL_MS: '100', FAUCET_SWEEP_MS: '3600000' }, stdio: 'ignore' });
  const answers = [];
  try {
    for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/player`); break; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    // 40 welcomes of fresh accounts, from 40 /64s of one /48 (well inside the hour's per-network share of 666,666 sat), one at a time
    for (let i = 0; i < 40; i++) {
      const account = (i + 1).toString(16).padStart(64, '0');
      const r = await fetch(`http://127.0.0.1:${port}/player`, { method: 'POST', headers: { 'x-forwarded-for': `2001:db8:77:${(i + 1).toString(16)}::1` },
        body: JSON.stringify({ kind: 'welcome', account, invoice: `lntb30u1p${String(i).padStart(4, 'q').replace(/\d/g, (d) => 'acdefghjkl'[d])}${'q'.repeat(40)}` }) });
      answers.push(await r.json());
    }
  } finally { child.kill(); }
  const held = answers.filter((x) => x && x.ok === true && x.pending === true).length;
  let pays = []; try { pays = readFileSync(join(dir, 'pays.log'), 'utf8').trim().split('\n').filter(Boolean); } catch { pays = []; }
  let book = {}; try { book = JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { book = {}; }
  const inFlight = (book.players || []).filter((x) => x.pending).length;
  assert.ok(held < 40, `all ${held} of 40 payments to one stranger's node are left hanging in flight (${pays.length} payinvoice calls, ${inFlight} pending rows in the book): the faucet never stops paying a destination that holds every HTLC. First answer: ${JSON.stringify(answers[0])}`);
});
