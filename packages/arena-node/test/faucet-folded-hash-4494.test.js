// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4494 - KANBAN #1489 sm1-faucet-1 (state machine audit 2026-12-08, SM-19 faucet book x the #4163 fold): grant() refuses a payment hash already on any
// row (#2473/#2505: "a hash already booked is not a new grant"). The fold (#4163) takes settled player rows two days back out of book.players, so
// their hashes are no longer on any row. An invoice the faucet PAID three days ago is then taken again for ANOTHER account: the payer answers
// "invoice is already paid" (no status line), trackpayment says SUCCEEDED (the old payment), so the grant is parked in `unsure`, and the sweep
// books it "paid after all" for the new account. The book then holds a welcome nobody paid: the account is refused its real welcome for good,
// and the day/hour caps count sats that never left. The real tools/faucet.mjs, a fake lncli.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const FAUCET = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'faucet.mjs');
const H = 'c3'.repeat(32), H2 = 'd4'.repeat(32);
const OLD = 'aa'.repeat(32), VICTIM = 'bb'.repeat(32);

test('#1489 sm1-faucet-1: a hash the faucet paid before the fold is not booked again as a new account\'s welcome', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-1-'));
  const atMs = Date.now() - 3 * 86400000;
  writeFileSync(join(dir, 'book.json'), JSON.stringify({ paid: [], unsure: [], refills: [],
    players: [{ account: OLD, kind: 'welcome', ip: '198.51.100.9', sats: 3000, atMs, hash: H }] }));
  const fake = join(dir, 'lncli');
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), inv = a[a.length - 1];
if (a.includes('decodepayreq')) { console.log(JSON.stringify({ num_satoshis: '3000', num_msat: '3000000', payment_hash: inv.includes('fresh') ? '${H2}' : '${H}', destination: '02${'44'.repeat(32)}' })); process.exit(0); }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: '03${'66'.repeat(32)}' })); process.exit(0); }
if (a.includes('payinvoice')) { if (inv.includes('fresh')) { console.log('Payment status: SUCCEEDED'); process.exit(0); } console.error('[lncli] rpc error: code = Unknown desc = invoice is already paid'); process.exit(1); }
if (a.includes('trackpayment')) { console.log('Payment status: SUCCEEDED'); process.exit(0); }
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const port = 20000 + Math.floor(Math.random() * 9000);
  const child = spawn(process.execPath, [FAUCET], { env: { ...process.env, FAUCET_PORT: String(port), FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_LNCLI: fake, FAUCET_PAYERS: `${dir}|127.0.0.1:1`, FAUCET_SWEEP_MS: '1500', FAUCET_FEEDBACK_DB: join(dir, 'fb.db') }, stdio: 'ignore' });
  const book = () => { try { return JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { return {}; } };
  const ask = async (account, invoice) => (await fetch(`http://127.0.0.1:${port}/player`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ kind: 'welcome', account, invoice }) })).json();
  try {
    for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${port}/player`); break; } catch { await new Promise((ok) => setTimeout(ok, 100)); } }
    for (let i = 0; i < 30 && (book().players || []).length; i++) await new Promise((ok) => setTimeout(ok, 100));   // the start fold ran
    const folded = { players: (book().players || []).length, welcomed: book().welcomed };
    const replay = await ask(VICTIM, `lntb30u1pold${'q'.repeat(40)}`);
    await new Promise((ok) => setTimeout(ok, 4000));   // two sweep passes
    const b = book();
    const booked = (b.players || []).filter((p) => p.account === VICTIM);
    const real = await ask(VICTIM, `lntb30u1pfresh${'q'.repeat(40)}`);
    console.log('  MEASURED #1489 sm1-faucet-1:', JSON.stringify({ folded, replay, victimRows: booked, unsure: (b.unsure || []).length, realWelcome: real }));
    assert.equal(booked.length, 0, 'a welcome nobody paid is booked for the account: the old invoice (paid 3 days ago, folded) was taken again and the sweep booked it "paid after all"');
    assert.equal(real.ok, true, 'the account is refused its real welcome');
  } finally { child.kill(); }
});
