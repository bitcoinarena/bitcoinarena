// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1489 sm1-faucet-3 (state machine audit, SM-19 faucet book, the installer's POST /faucet): pay() sends first and writes the book after
// (the players' grant writes before paying, "a crash pays nobody twice" - this door does not). bitcoind's sendtoaddress answering later than the
// faucet's 30 s RPC timeout (a big wallet, a busy node) has sent the coins, but pay() throws, nothing is booked, and the installer's retry - the
// same address - passes "this address got coins from the faucet already" and is paid a second time (up to 1,500,000 sat each).
// The real tools/faucet.mjs against a fake bitcoind wallet RPC that records every sendtoaddress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { faucetFixture, until } from './faucet-fixture.js';


test('#1489 sm1-faucet-3: a send that answered after the RPC timeout is not paid again to the same address', { timeout: 110000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-3-'));
  writeFileSync(join(dir, 'cookie'), 'user:pass');
  const sends = [];
  const rpc = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
    const j = JSON.parse(raw);
    const answer = (result) => { if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ result, error: null, id: j.id })); } };
    if (j.method === 'getbalances') return answer({ mine: { trusted: 1 } });
    if (j.method === 'sendtoaddress') {
      // bitcoind sends at once (the wallet commits the transaction); the FIRST answer comes after the faucet's 30 s signal
      sends.push(j.params.address);
      const txid = String(sends.length).repeat(64).slice(0, 64);
      return answer(txid);
    }
    return answer(null);
  }); });
  await new Promise((r) => rpc.listen(0, '127.0.0.1', r));
  // the faucet's first send ends as its 30 s signal ends it, once bitcoind has it, without the 30 s
  let late = true;
  const slow = async (url, init) => { const r = await fetch(url, { ...init, signal: undefined }); if (!late || !String(init?.body).includes('"sendtoaddress"')) return r;
    late = false; await r.text(); throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: `http://127.0.0.1:${rpc.address().port}/wallet/faucet`, FAUCET_COOKIE: join(dir, 'cookie') }, { fetch: slow });
  try {
    const ask = async () => { const r = await fetch(`${child.url}/faucet`, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.7' },
      body: JSON.stringify({ address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', sats: 1500000 }) }); return { status: r.status, ...(await r.json()) }; };
    const first = await ask();
    const again = await ask();
    let book = {}; try { book = JSON.parse(readFileSync(join(dir, 'book.json'), 'utf8')); } catch { book = {}; }
    console.log('  MEASURED #1489 sm1-faucet-3:', JSON.stringify({ first: [first.status, first.ok, first.why], again: [again.status, again.ok, again.why || again.txid], sends: sends.length, booked: (book.paid || []).length }));
    assert.equal(sends.length, 1, `the faucet sent ${sends.length} times to one address: its first send was never booked`);
  } finally { child.close(); rpc.close(); }
});

// pay() reads the book, then waits for bitcoind's balance, then books: only the queue keeps a second ask from being decided on the same book. One
// caller's second ask is held at the door (#4643), so the two here come from two addresses
test('two asks for one address at the same moment, bitcoind answering late: it is paid once', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-sm1-faucet-3b-'));
  writeFileSync(join(dir, 'cookie'), 'user:pass');
  const sends = [], held = [];
  let late = true;
  const rpc = createServer((req, res) => { let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
    const j = JSON.parse(raw);
    const answer = (result) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ result, error: null, id: j.id })); };
    if (j.method === 'getbalances') { const say = () => answer({ mine: { trusted: 1 } }); return late ? held.push(say) : say(); }
    if (j.method === 'sendtoaddress') { sends.push(j.params.address); return answer(String(sends.length).repeat(64).slice(0, 64)); }
    return answer(null);
  }); });
  await new Promise((r) => rpc.listen(0, '127.0.0.1', r));
  const child = await faucetFixture(dir, { FAUCET_BOOK: join(dir, 'book.json'), FAUCET_PENDING: join(dir, 'pending.txt'),
    FAUCET_RPC_URL: `http://127.0.0.1:${rpc.address().port}/wallet/faucet`, FAUCET_COOKIE: join(dir, 'cookie') });
  try {
    const ask = async (ip) => (await fetch(`${child.url}/faucet`, { method: 'POST', headers: { 'x-forwarded-for': ip },
      body: JSON.stringify({ address: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', sats: 1500000 }) })).json();
    const both = Promise.all([ask('198.51.100.7'), ask('203.0.113.7')]);
    await until('the first balance read', () => held.length);
    // held a while longer: without the queue the second ask reads the balance too, on a book that does not name the address yet
    for (let turns = 0; held.length < 2 && turns < 100; turns++) await new Promise((ok) => setTimeout(ok, 5));
    late = false; for (const say of held.splice(0)) say();
    const answers = await both;
    assert.equal(sends.length, 1, `the faucet sent ${sends.length} times to one address`);
    assert.deepEqual(answers.map((a) => (a.ok ? 'paid' : a.why)).sort(), ['paid', 'this address got coins from the faucet already']);
  } finally { child.close(); rpc.close(); }
});
