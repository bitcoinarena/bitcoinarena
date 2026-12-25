// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1381 (the owner 2026-11-09: a new wallet's test sats never arrived): the players' faucet answers "paid" only for a payment on its way.
// The real tools/faucet.mjs against a fake lncli: each payer's payinvoice fails at once, times out, or succeeds; after a timeout its payment's
// own state (listpayments) is FAILED, held in flight (the federation's incoming contract), or nothing at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { faucetFixture } from './faucet-fixture.js';

const HASH = 'ab'.repeat(32);
// payers: { 'rpc': { pay: 'fail' | 'timeout' | 'ok', state: 'FAILED' | 'HELD' | 'NONE' | 'SUCCEEDED' } }
async function ask(payers) {
  const dir = mkdtempSync(join(tmpdir(), 'faucet1381-'));
  writeFileSync(join(dir, 'spec.json'), JSON.stringify(payers));
  const fake = join(dir, 'lncli');
  writeFileSync(fake, `#!${process.execPath}
const a = process.argv.slice(2), spec = JSON.parse(require('fs').readFileSync(${JSON.stringify(join(dir, 'spec.json'))}, 'utf8'));
const me = spec[(a.find((x) => x.startsWith('--rpcserver=')) || '').slice(12)] || {};
if (a.includes('decodepayreq')) { console.log(JSON.stringify({ num_satoshis: '500', payment_hash: '${HASH}', destination: spec.destination || 'none' })); process.exit(0); }
if (a.includes('getinfo')) { console.log(JSON.stringify({ identity_pubkey: me.key || 'k-' + (a.find((x) => x.startsWith('--rpcserver=')) || '') })); process.exit(0); }
if (a.includes('payinvoice')) require('fs').appendFileSync(${JSON.stringify(join(dir, 'pays.log'))}, ((a.find((x) => x.startsWith('--rpcserver=')) || '').slice(12)) + '\\n');
if (a.includes('payinvoice')) {
  if (me.pay === 'fail') { console.error('[lncli] rpc error: self-payments not allowed'); process.exit(1); }
  if (me.pay === 'ok') { console.log('Payment status: SUCCEEDED'); process.exit(0); }
  setTimeout(() => process.exit(1), 30000); return;
}
if (a.includes('listpayments')) {
  const p = me.state === 'NONE' ? [] : [{ payment_hash: '${HASH}', status: me.state === 'HELD' ? 'IN_FLIGHT' : me.state, htlcs: me.state === 'HELD' ? [{ status: 'IN_FLIGHT' }] : [] }];
  console.log(JSON.stringify({ payments: p })); process.exit(0);
}
console.log('{}');
`);
  chmodSync(fake, 0o755);
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: 'http://127.0.0.1:1/wallet/x', FAUCET_COOKIE: join(dir, 'none'), FAUCET_LNCLI: fake, FAUCET_FEEDBACK_DB: join(dir, 'fb.db'),
    FAUCET_PAYERS: Object.keys(payers).filter((k) => k !== 'destination').map((rpc) => `${dir}|${rpc}`).join(','), FAUCET_PAY_WAIT_MS: '800', FAUCET_PAY_SETTLE_MS: '1500', FAUCET_PAY_POLL_MS: '200' }, { clock: true, lncli: true });
  try {
    const r = await child.during(fetch(`${child.url}/player`, { method: 'POST', body: JSON.stringify({ kind: 'welcome', account: 'cd'.repeat(32), invoice: `lntb5u1p${'q'.repeat(40)}` }) }));
    const out = await r.json();
    let pays = []; try { pays = readFileSync(join(dir, 'pays.log'), 'utf8').trim().split('\n'); } catch { pays = []; }
    return Object.defineProperty(out, 'pays', { value: pays, enumerable: false });
  } finally { child.close(); }
}

test('#1381 a payment that times out and then FAILED (no route) is not told as paid', async () => {
  const r = await ask({ '127.0.0.1:1': { pay: 'timeout', state: 'FAILED' } });
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.match(r.why, /try again/);
});

test('#1381 a payment that times out while the federation holds it in flight is paid', async () => {
  // in flight is not final: the answer says pending with its hash (kanban #2100), so the page keeps its welcome flag until the sats land
  assert.deepEqual(await ask({ '127.0.0.1:1': { pay: 'timeout', state: 'HELD' } }), { ok: true, sats: 500, pending: true, hash: 'ab'.repeat(32) });
});

test('#1381 a payment that times out and never went out is not paid', async () => {
  assert.equal((await ask({ '127.0.0.1:1': { pay: 'timeout', state: 'NONE' } })).ok, false);
});

test('#1381 the 11-09 case: payer a cannot pay its own gateway, payer b finds no route - not paid; with b\'s route back, paid', async () => {
  assert.equal((await ask({ '127.0.0.1:1': { pay: 'fail' }, '127.0.0.1:2': { pay: 'timeout', state: 'FAILED' } })).ok, false);
  assert.deepEqual(await ask({ '127.0.0.1:1': { pay: 'fail' }, '127.0.0.1:2': { pay: 'ok' } }), { ok: true, sats: 500 });
  assert.deepEqual(await ask({ '127.0.0.1:1': { pay: 'fail' }, '127.0.0.1:2': { pay: 'timeout', state: 'SUCCEEDED' } }), { ok: true, sats: 500 });
});

test('#1381 the payer whose own node the invoice names is asked last, so the other pays at once', async () => {
  const r = await ask({ destination: 'node-a', '127.0.0.1:1': { key: 'node-a', pay: 'fail' }, '127.0.0.1:2': { key: 'node-b', pay: 'ok' } });
  assert.deepEqual(r, { ok: true, sats: 500 });
  assert.deepEqual(r.pays, ['127.0.0.1:2'], 'payer a was asked to pay its own node');
});
