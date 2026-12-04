// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT faucet a9-1-1 (role a: a reporter holding ONE open reward link of his own): the rewards' queue (oneBounty, kanban #2023) runs every LNURL
// claim's payinvoice one after another, inside the queue (lncli up to 75 s). A hold invoice that the reporter cancels before lncli gives up is a
// sure failure (FAILED, not timed out): claim() opens his link again. So he queues many callbacks of his own link at once, each with a fresh hold
// invoice; each one in turn finds the link open, takes it, holds the bounty payer until he cancels, and opens it again for the next. Every other
// reporter's claim (and the admin's pay-to-address) waits behind all of them - past a wallet's callback wait, with the invoice expiring meanwhile.
// The stand-in lncli holds a "hold" invoice 4 s (the real hold is up to ~75 s) and pays any other invoice at once.
// SAFE BEHAVIOUR asserted: an honest reporter's claim sent right after the attacker's queued claims is answered OK within a wallet's patience
// (here 6 s, i.e. not behind the attacker's 5 x 4 s of holds).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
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

test('audit faucet a9-1-1: one reporter\'s cancelled hold invoices on his own reward link do not hold every other reporter\'s claim', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-faucet-a9-1-1-'));
  const lncli = join(dir, 'lncli');
  writeFileSync(lncli, `#!/bin/bash
cmd=""; for a in "$@"; do case "$a" in decodepayreq|payinvoice|listpayments|state|trackpayment|getinfo) cmd="$a";; esac; done
inv="\${@: -1}"
h=$(echo -n "$inv" | sha256sum | cut -c1-64)
case "$cmd" in
  state) echo '{"state": "SERVER_ACTIVE"}';;
  getinfo) echo '{"identity_pubkey": "02${'1'.repeat(64)}"}';;
  decodepayreq) sats=$(echo "$inv" | sed -E 's/^ln(tb|bc)([0-9]+)x.*/\\2/'); echo "{\\"num_satoshis\\":\\"$sats\\",\\"payment_hash\\":\\"$h\\"}";;
  payinvoice) echo "$(date +%s%N) $inv" >> "${join(dir, 'pay.log')}"
    case "$inv" in *hold*) sleep 4; echo "Payment hash: $h"; echo "Payment status: FAILED"; echo "Failure reason: FAILURE_REASON_INCORRECT_PAYMENT_DETAILS";;
      *) echo "Payment hash: $h"; echo "Payment status: SUCCEEDED";; esac;;
  trackpayment) echo "Payment status: IN_FLIGHT";;
  listpayments) echo '{"payments":[]}';;
esac
`);
  chmodSync(lncli, 0o755);
  writeFileSync(join(dir, 'token'), 'x');
  const db = join(dir, 'feedback.db');
  const seed = openFeedbackStore(db);
  const mk = (n, text) => { const ev = signed(key(n), FEEDBACK_KIND, [['t', 'bug']], JSON.stringify({ happened: text }));
    assert.equal(seed.take(ev).ok, true); assert.equal(seed.approve(ev.id, 1000, { played: () => true, by: 'admin' }).ok, true);
    return seed.createReward(ev.id, { network: 'testnet4' }).reward.k1; };
  const k1Attacker = mk(7, 'The withdraw page shows the wrong amount after a reload of the reward link, every single time I try it.');
  const k1Honest = mk(8, 'The lobby never lists my open Rock Paper Scissors table after a reconnect, the other side cannot join it.');
  seed.close();

  const chatServer = createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200); res.end('{}'); }); });
  await new Promise((r) => chatServer.listen(0, '127.0.0.1', r));
  const port = 20000 + Math.floor(Math.random() * 9000);
  const faucet = spawn(process.execPath, [fileURLToPath(new URL('../tools/faucet.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FAUCET_PORT: String(port), FAUCET_CHAT_URL: `http://127.0.0.1:${chatServer.address().port}`, FAUCET_CHAT_CHANNEL: '6', FAUCET_CHAT_TOKEN_FILE: join(dir, 'token'),
      FAUCET_FEEDBACK_DB: db, FAUCET_FEEDBACK_MINE_URLS: 'https://testnet.example/api/faucet/feedback/mine', FAUCET_FOUNDING_FILE: join(dir, 'founding.jsonl'), FAUCET_BOOK: join(dir, 'book.json'),
      FAUCET_LNCLI: lncli, FAUCET_BOUNTY_PAYER: `${dir}|127.0.0.1:1`, FAUCET_PUBLIC_BASE: 'https://testnet.example/api/faucet', FAUCET_BOUNTY_ORIGINS: 'https://arena-fb-private.example', FAUCET_BOUNTY_NETWORK: 'testnet4' } });
  const base = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 80; i++) { try { await fetch(`${base}/feedback/mine`); break; } catch { await sleep(100); } }
    // the attacker: five callbacks of his own link at once, each a fresh hold invoice he cancels
    const attack = [1, 2, 3, 4, 5].map((i) => fetch(`${base}/lnurlw/${k1Attacker}/callback?k1=${k1Attacker}&pr=lntb1000x${'hold'}${i}${'q'.repeat(30)}`).then((r) => r.json()));
    await sleep(300);
    // an honest reporter's wallet claims his own link right after
    const t0 = Date.now();
    const honest = await Promise.race([
      fetch(`${base}/lnurlw/${k1Honest}/callback?k1=${k1Honest}&pr=lntb1000x${'honest'}${'q'.repeat(30)}`).then((r) => r.json()),
      sleep(6000).then(() => ({ status: 'NO ANSWER within 6 s' })),
    ]);
    const waitedMs = Date.now() - t0;
    const attackAnswers = await Promise.all(attack);
    let pays = []; try { pays = readFileSync(join(dir, 'pay.log'), 'utf8').trim().split('\n').map((l) => l.split(' ')[1]); } catch { pays = []; }
    const facts = { honest, waitedMs, attackAnswers: attackAnswers.map((a) => a.reason || a.status), payinvoiceOrder: pays };
    console.log('  FACTS a9-1-1:', JSON.stringify(facts));
    // With payinvoice outside oneBounty and per-link concurrency guarded (kanban #3942), only the first concurrent hold reaches payinvoice;
    // the remaining concurrent callbacks on the same link are refused immediately while it is paying (the pre-fix >= 2 check witnessed the bug).
    assert.equal(pays.filter((p) => /hold/.test(p)).length, 1, 'only one concurrent hold invoice on the attacker\'s link reaches payinvoice');
    assert.equal(honest.status, 'OK', `the honest reporter's claim is answered OK within a wallet's wait, not behind the attacker's holds (waited ${waitedMs} ms, got ${JSON.stringify(honest)})`);
  } finally { faucet.kill(); chatServer.close(); }
});
