// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 outsider-client 3: bypass of #3692 - the page's own NWC client (nostr/nwc.js, bundled as ARENA_NOSTR: nwcPay is what the
// deposit dialog and the zap / developer-tip dialog call) still reports a payment request that WENT OUT as plainly failed.
// #3692 taught src/nwc.js nwcCall that once the request is sent, only the wallet's own answer says "not done" (every other ending carries
// sent: true, payInvoice answers unknown). The page does not use that function: index.html's zap pay() calls ARENA_NOSTR.nwcPay, i.e.
// nostr/nwc.js nwcRequest, which rejects with a bare Error when the wallet's relay (role c: the relay of the player's NWC link, or any relay
// between) takes the pay_invoice, hands it to the wallet, and then withholds the wallet's answer (or answers OK false after forwarding it).
// The tip dialog then says "Not sent: the wallet did not pay: ..." and re-enables the button; the next press makes a fresh invoice and the
// wallet pays again - the player pays the tip twice (or more), each time told nothing was sent.
// SAFE: an nwcPay failure after the request was published is marked as possibly paid (sent / unknown), never as a plain failure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { SimplePool } from 'nostr-tools/pool';
import { nwcPay } from '../nostr/nwc.js';

const hex = (b) => Buffer.from(b).toString('hex');

test('q92-3: a pay_invoice the relay forwarded and whose answer it withheld is not reported as a plain failure', { timeout: 30000 }, async () => {
  const forwarded = [];
  const relay = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => relay.on('listening', r));
  relay.on('connection', (ws) => ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m[0] === 'REQ') { if ((m[2].kinds || []).includes(13194)) ws.send(JSON.stringify(['EOSE', m[1]])); return; }   // the answer sub: never fed
    if (m[0] === 'EVENT') { forwarded.push(m[1]); ws.send(JSON.stringify(['OK', m[1].id, true, ''])); }   // taken and handed to the wallet
  }));
  const walletPk = getPublicKey(generateSecretKey());
  const uri = `nostr+walletconnect://${walletPk}?relay=ws://127.0.0.1:${relay.address().port}&secret=${hex(generateSecretKey())}`;
  const pool = new SimplePool();
  let err = null;
  try { await nwcPay(uri, 'lntb210n1pexample', { pool, timeoutMs: 2000 }); } catch (e) { err = e; }
  pool.destroy?.();
  relay.close();
  console.log(`requests the relay handed to the wallet: ${forwarded.filter((e) => e.kind === 23194).length}; nwcPay said: ${err && err.message} (sent=${err && err.sent}, unknown=${err && err.unknown})`);
  assert.equal(forwarded.filter((e) => e.kind === 23194).length, 1, 'the pay_invoice reached the wallet');
  assert.ok(err, 'nwcPay failed');
  assert.ok(err.sent === true || err.unknown === true,
    'the request went out and the wallet may have paid, but nwcPay rejected with a plain error - the zap dialog says "Not sent" and offers to pay again');
});
