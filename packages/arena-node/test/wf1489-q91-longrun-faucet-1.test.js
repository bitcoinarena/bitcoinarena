// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 q91-longrun-faucet-1 (long-running state): the players' faucet FAILS CLOSED while `unsure` holds UNSURE_CAP (500) rows (#2132),
// and only the sweep empties it. A grant whose payinvoice EXITS with an lncli error and no "Payment status:" line (an expired invoice: lnd's
// SendPaymentV2 answers "invoice expired" before any payment is made) is not "definitely failed" (#2187 counts only a printed FAILED), so it is
// parked in `unsure`. A stranger posts 500 top-ups of fresh accounts with expired invoices from three addresses: the list is full in seconds and
// every honest welcome is refused "the faucet is checking earlier payments" until the next sweep; the sweep forgets the rows (NONE), which then no
// longer count toward any address or day cap, so the same three addresses fill it again - the players' faucet stays closed for as long as he likes.
// SAFE BEHAVIOUR: a payment lnd refused to start (not initiated) does not close the faucet for everyone else; an honest welcome is paid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { faucetFixture } from './faucet-fixture.js';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const hex = (n, w = 64) => n.toString(16).padStart(w, '0');

function rig(sweepMs = 120000) {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q91-longrun-faucet-1-'));
  const paysLog = join(dir, 'pays.log');
  // a made-up lncli, no child (4 a top-up were most of this test's time): the invoice's last 64 characters are its payment hash; 'lntb30u' is
  // 3,000 sat, else 300; an invoice whose text holds 'exp' is expired - payinvoice exits 1 at once with lnd's rpc error and no status line;
  // trackpayment of any never-made payment: not initiated. Every invoice is from a node of its own, and the floods go 20 at a time: the faucet's caps on
  // payments in flight to strangers' nodes (#4336) would else refuse most of a flood before a payer was ever asked, and it never reached 500
  const lncli = (args) => {
    const inv = args.findLast((a) => a.startsWith('lntb')) || '', sats = inv.startsWith('lntb30u') ? 3000 : 300;
    if (args.includes('getinfo')) return { out: '{"identity_pubkey":"payer"}\n' };
    if (args.includes('decodepayreq')) return { out: `${JSON.stringify({ num_satoshis: String(sats), num_msat: `${sats}000`, payment_hash: inv.slice(-64), destination: `dest${inv.slice(-64)}` })}\n` };
    if (args.includes('payinvoice')) {
      if (inv.includes('exp')) return { err: '[lncli] rpc error: code = Unknown desc = invoice expired. Valid until 2026-12-01 10:00:00 +0000 UTC\n', code: 1 };
      appendFileSync(paysLog, `${inv}\n`); return { out: 'Payment status: SUCCEEDED, preimage: 00\n' };
    }
    if (args.includes('trackpayment')) return { err: "[lncli] rpc error: code = Unknown desc = payment isn't initiated\n", code: 1 };
    if (args.includes('listpayments')) return { out: '{"payments":[]}\n' };
    return { out: '{}\n' };
  };
  let child = null;
  const env = { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: '', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: 'made-up', FAUCET_PAYERS: `${dir}|127.0.0.1:1`,
    FAUCET_PAY_WAIT_MS: '3000', FAUCET_PAY_SETTLE_MS: '500', FAUCET_PAY_POLL_MS: '100', FAUCET_SWEEP_MS: String(sweepMs) };
  const start = async () => {
    child = await faucetFixture(dir, env, { lncli });
  };
  const stop = async () => { if (child) { child.close(); child = null; } };
  const book = () => { try { return JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { return {}; } };
  const ask = async (kind, account, invoice, ip) => (await fetch(`${child.url}/player`, { method: 'POST', headers: { 'x-forwarded-for': ip },
    body: JSON.stringify({ kind, account, invoice }) })).json();
  const paid = () => { try { return readFileSync(paysLog, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  return { start, stop, book, ask, paid };
}

test('#1489 q91-longrun-faucet-1: 500 expired-invoice top-ups from three addresses fill `unsure` and every honest welcome is refused', { timeout: 240000 }, async () => {
  const r = rig();
  await r.start();
  try {
    // the stranger: three IPv4 addresses in three /24s, a fresh account per top-up, 167 each (under PLAYER_PER_IP_PER_DAY 200 and every share)
    const ips = ['198.51.100.7', '203.0.113.7', '192.0.2.7'];
    const asks = [];
    for (let i = 0; i < 501; i++) asks.push({ account: hex(1000 + i), invoice: `lntb3u1pexp${hex(5000 + i)}`, ip: ips[i % 3] });
    const t0 = Date.now(), answers = [];
    for (let i = 0; i < asks.length; i += 20) answers.push(...await Promise.all(asks.slice(i, i + 20).map((a) => r.ask('topup', a.account, a.invoice, a.ip))));
    const floodMs = Date.now() - t0;
    const unsure = (r.book().unsure || []).length;
    // an honest new player elsewhere, right after
    const honest = await r.ask('welcome', 'cd'.repeat(32), `lntb30u1phonest${hex(9)}`, '100.64.9.9');
    const facts = { floodMs, unsure, refusedFlood: answers.filter((x) => !x.ok).length, lastFloodWhy: answers[answers.length - 1].why,
      honest: honest.ok ? 'paid' : honest.why, honestPaid: r.paid().length };
    console.log('  FACTS q91-longrun-faucet-1:', JSON.stringify(facts));
    // kanban #4210: with the fix nothing is parked (each payer's trackpayment says the payment never started) - the honest welcome is what counts
    assert.ok(unsure < 500, 'the expired-invoice grants filled unsure');
    assert.equal(facts.honest, 'paid', 'an honest welcome is refused because a stranger\'s never-started payments filled `unsure`');
  } finally { await r.stop(); }
});

test('#1489 q91-longrun-faucet-1 (again): the sweep forgets the rows, they stop counting, and the same three addresses close the faucet again', { timeout: 240000 }, async () => {
  const r = rig(15000);
  await r.start();
  try {
    const ips = ['198.51.100.7', '203.0.113.7', '192.0.2.7'];
    const flood = async (base) => { const asks = []; for (let i = 0; i < 500; i++) asks.push({ account: hex(base + i), invoice: `lntb3u1pexp${hex(base + 50000 + i)}`, ip: ips[i % 3] });
      for (let i = 0; i < asks.length; i += 20) await Promise.all(asks.slice(i, i + 20).map((a) => r.ask('topup', a.account, a.invoice, a.ip))); return (r.book().unsure || []).length; };
    const first = await flood(1000);
    let cleared = null; for (let i = 0; i < 60 && cleared === null; i++) { await sleep(1000); if ((r.book().unsure || []).length === 0) cleared = i; }
    const second = await flood(20000);
    const honest = await r.ask('welcome', 'ce'.repeat(32), `lntb30u1phonest${hex(10)}`, '100.64.9.10');
    const facts = { first, clearedAfterS: cleared, second, honest: honest.ok ? 'paid' : honest.why };
    console.log('  FACTS q91-longrun-faucet-1 (again):', JSON.stringify(facts));
    assert.equal(facts.honest, 'paid', 'the same three addresses closed the players\' faucet again after the sweep');
  } finally { await r.stop(); }
});
