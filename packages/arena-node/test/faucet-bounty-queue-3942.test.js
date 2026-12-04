// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #3942 (audit faucet a9-1-1): payinvoice runs outside oneBounty after the open->paying CAS, one link runs at most one claim at a time,
// and a public LNURL callback whose payment surely FAILED waits FAUCET_BOUNTY_FAIL_COOLDOWN_MS before that link is tried again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { eventId } from '../src/nostr-relay.js';
import { FEEDBACK_KIND, openFeedbackStore } from '../src/feedback-store.js';

const hex = (b) => Buffer.from(b).toString('hex');
const key = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, pubkey: hex(schnorr.getPublicKey(secret)) }; };
const signed = (k, kind, tags, content = '') => { const e = { pubkey: k.pubkey, created_at: Math.floor(Date.now() / 1000), kind, tags, content };
  e.id = eventId(e); e.sig = hex(schnorr.sign(Buffer.from(e.id, 'hex'), k.secret)); return e; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('#3942 feedback-store deferPay commits open->paying before pay() runs, fires onFailed on sure failure, and supports payToAddress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fb-3942-store-'));
  const store = openFeedbackStore(join(dir, 'feedback.db'));
  try {
    const mk = (n, addr = null) => {
      const ev = signed(key(n), FEEDBACK_KIND, [['t', 'bug']], JSON.stringify({ happened: `Report ${n}: the lobby froze after a reconnect and stayed stuck`, ...(addr ? { lnAddress: addr } : {}) }));
      assert.equal(store.take(ev).ok, true);
      assert.equal(store.approve(ev.id, 1000, { played: () => true, by: 'admin' }).ok, true);
      return store.createReward(ev.id, { network: 'testnet4' }).reward.k1;
    };
    const k1A = mk(11);
    const k1B = mk(12);
    const k1Addr = mk(13, 'alice@wallet.example');
    const decode = async (inv) => ({ ok: true, amountSats: 1000, paymentHash: inv.slice(-64).padStart(64, 'a') });

    let payCallsA = 0, failedCallsA = 0;
    const stepA = await store.claim(k1A, 'lntb1000xfirst', {
      decode,
      pay: async () => { payCallsA++; return { ok: false, failed: true, why: 'hold cancelled' }; },
      network: 'testnet4',
      deferPay: true,
      onFailed: () => { failedCallsA++; },
    });
    assert.equal(typeof stepA.pay, 'function', 'deferPay returns a pay thunk after CAS');
    assert.equal(payCallsA, 0, 'pay() has not run yet');

    // While k1A is paying (before stepA.pay() runs), a second claim on k1A is refused and k1B can claim concurrently
    const dupA = await store.claim(k1A, 'lntb1000xsecond', { decode, pay: async () => ({ ok: true }), network: 'testnet4', deferPay: true });
    assert.deepEqual(dupA, { status: 'ERROR', reason: 'this reward is being paid' });
    const stepB = await store.claim(k1B, 'lntb1000xhonest', { decode, pay: async () => ({ ok: true }), network: 'testnet4', deferPay: true });
    assert.equal(typeof stepB.pay, 'function');
    assert.deepEqual(await stepB.pay(), { status: 'OK' });

    // Now finish k1A's failed payment: reopens to open and triggers onFailed
    const resA = await stepA.pay();
    assert.deepEqual(resA, { status: 'ERROR', reason: 'the payment failed: try again' });
    assert.equal(payCallsA, 1);
    assert.equal(failedCallsA, 1);
    assert.equal(store.rewards().find((r) => r.k1 === k1A).state, 'open');

    // payToAddress with deferPay commits paying before running pay() and marks paid when pay() resolves
    let addrPaid = false;
    const stepAddr = await store.payToAddress(k1Addr, {
      invoiceFor: async () => ({ ok: true, invoice: 'lntb1000xaddr' }),
      decode,
      pay: async () => { addrPaid = true; return { ok: true }; },
      network: 'testnet4',
      deferPay: true,
    });
    assert.equal(typeof stepAddr.pay, 'function');
    assert.equal(addrPaid, false);
    const dupAddr = await store.claim(k1Addr, 'lntb1000xrace', { decode, pay: async () => ({ ok: true }), network: 'testnet4' });
    assert.deepEqual(dupAddr, { status: 'ERROR', reason: 'this reward is being paid' });
    const doneAddr = await stepAddr.pay();
    assert.equal(addrPaid, true);
    assert.equal(doneAddr.ok, true);
    assert.equal(doneAddr.status, 'paid');
    assert.equal(doneAddr.reward.state, 'paid');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#3942 faucet enforces per-link concurrency and post-FAILED cooldown without penalizing decode errors', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'faucet-3942-'));
  const lncli = join(dir, 'lncli');
  const decodeLog = join(dir, 'decode.log');
  const payLog = join(dir, 'pay.log');
  writeFileSync(lncli, `#!/bin/bash
cmd=""; for a in "$@"; do case "$a" in decodepayreq|payinvoice|listpayments|state|trackpayment|getinfo) cmd="$a";; esac; done
inv="\${@: -1}"
h=$(echo -n "$inv" | sha256sum | cut -c1-64)
case "$cmd" in
  state) echo '{"state": "SERVER_ACTIVE"}';;
  getinfo) echo '{"identity_pubkey": "02${'2'.repeat(64)}"}';;
  decodepayreq) echo "$inv" >> "${decodeLog}"
    sats=$(echo "$inv" | sed -E 's/^ln(tb|bc)([0-9]+)x.*/\\2/')
    echo "{\\"num_satoshis\\":\\"$sats\\",\\"payment_hash\\":\\"$h\\"}" ;;
  payinvoice) echo "$inv" >> "${payLog}"
    case "$inv" in
      *hold*) sleep 1; echo "Payment hash: $h"; echo "Payment status: FAILED"; echo "Failure reason: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS";;
      *) echo "Payment hash: $h"; echo "Payment status: SUCCEEDED";;
    esac;;
  trackpayment) echo "Payment status: IN_FLIGHT";;
  listpayments) echo '{"payments":[]}';;
esac
`);
  chmodSync(lncli, 0o755);
  writeFileSync(join(dir, 'token'), 'x');
  const db = join(dir, 'feedback.db');
  const seed = openFeedbackStore(db);
  const mk = (n, text) => {
    const ev = signed(key(n), FEEDBACK_KIND, [['t', 'bug']], JSON.stringify({ happened: text }));
    assert.equal(seed.take(ev).ok, true);
    assert.equal(seed.approve(ev.id, 1000, { played: () => true, by: 'admin' }).ok, true);
    return seed.createReward(ev.id, { network: 'testnet4' }).reward.k1;
  };
  const k1Hold = mk(21, 'First bug report about the withdraw flow getting stuck when reloading the reward page.');
  const k1BadInv = mk(22, 'Second bug report about the lobby timer resetting unexpectedly on reconnect.');
  seed.close();

  const chatServer = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200); res.end('{}'); }); });
  await new Promise((r) => chatServer.listen(0, '127.0.0.1', r));
  const port = 20000 + Math.floor(Math.random() * 9000);
  const faucet = spawn(process.execPath, [fileURLToPath(new URL('../tools/faucet.mjs', import.meta.url))], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      FAUCET_PORT: String(port),
      FAUCET_CHAT_URL: `http://127.0.0.1:${chatServer.address().port}`,
      FAUCET_CHAT_CHANNEL: '6',
      FAUCET_CHAT_TOKEN_FILE: join(dir, 'token'),
      FAUCET_FEEDBACK_DB: db,
      FAUCET_FEEDBACK_MINE_URLS: 'https://testnet.example/api/faucet/feedback/mine',
      FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'),
      FAUCET_BOOK: join(dir, 'book.json'),
      FAUCET_LNCLI: lncli,
      FAUCET_BOUNTY_PAYER: `${dir}|127.0.0.1:1`,
      FAUCET_PUBLIC_BASE: 'https://testnet.example/api/faucet',
      FAUCET_BOUNTY_ORIGINS: 'https://arena-fb-private.example',
      FAUCET_BOUNTY_NETWORK: 'testnet4',
      FAUCET_BOUNTY_FAIL_COOLDOWN_MS: '600',
    },
  });
  const base = `http://127.0.0.1:${port}`;
  const cb = (k1, pr) => fetch(`${base}/lnurlw/${k1}/callback?k1=${k1}&pr=${pr}`).then((r) => r.json());
  const readLines = (p) => { try { return readFileSync(p, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(`${base}/feedback/mine`); break; } catch { await sleep(100); } }

    // 1. Wrong-amount invoice does NOT trigger the post-FAILED cooldown: honest immediate retry succeeds
    const wrongAmt = await cb(k1BadInv, `lntb900xbad${'a'.repeat(30)}`);
    assert.equal(wrongAmt.status, 'ERROR');
    assert.match(wrongAmt.reason, /exactly 1000 sat/);
    const rightAmt = await cb(k1BadInv, `lntb1000xgood${'b'.repeat(30)}`);
    assert.deepEqual(rightAmt, { status: 'OK' });

    // 2. Concurrent hold callbacks on k1Hold: only one enters payinvoice, the rest are refused immediately
    const [h1, h2, h3] = await Promise.all([
      cb(k1Hold, `lntb1000xhold1${'c'.repeat(30)}`),
      cb(k1Hold, `lntb1000xhold2${'d'.repeat(30)}`),
      cb(k1Hold, `lntb1000xhold3${'e'.repeat(30)}`),
    ]);
    const reasons = [h1, h2, h3].map((r) => r.reason).sort();
    assert.deepEqual(reasons, ['the payment failed: try again', 'this reward is being paid', 'this reward is being paid']);
    const decodesBeforeCooldown = readLines(decodeLog).length;
    const paysBeforeCooldown = readLines(payLog).length;

    // 3. Immediate retry after FAILED is refused by the per-link cooldown without invoking lncli
    const cooled = await cb(k1Hold, `lntb1000xhold4${'f'.repeat(30)}`);
    assert.equal(cooled.status, 'ERROR');
    assert.match(cooled.reason, /last payment failed/);
    assert.equal(readLines(decodeLog).length, decodesBeforeCooldown, 'cooldown rejects before decodepayreq');
    assert.equal(readLines(payLog).length, paysBeforeCooldown, 'cooldown rejects before payinvoice');

    // 4. After cooldown elapses, a valid invoice on k1Hold pays OK
    await sleep(700);
    const recovered = await cb(k1Hold, `lntb1000xok${'g'.repeat(30)}`);
    assert.deepEqual(recovered, { status: 'OK' });
  } finally {
    faucet.kill();
    chatServer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
