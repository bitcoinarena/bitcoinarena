// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 n90-privacy-nostr-1: the zap address (src/zap-address.js, run by tools/zap-address.mjs) answers a stranger's LNURL
// callback with `no invoice was made: <the invoice() error>` - and tools/zap-address.mjs makes that error lncli's own stderr
// (`rej(new Error(String(se || e.message).trim()))`). Whenever LND is down, locked or misconfigured, any stranger who asks for a
// plain tip invoice (no key, no signature) reads the operator's filesystem layout (home dir, lnddir, network, macaroon path) and
// the LND RPC address and state.
// Safe: the refusal a stranger reads names no host path, RPC address or LND internals; the detail stays in the operator's log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serveZapAddresses } from '../src/zap-address.js';

const curve = { pointX: (s) => schnorr.getPublicKey(s), signSchnorr: (m, s) => schnorr.sign(m, s), verify: (sig, m, k) => schnorr.verify(sig, m, k) };
// what tools/zap-address.mjs's lncli() rejects with when lncli fails: its stderr, trimmed (real lncli wording)
const LNCLI_ERRORS = [
  '[lncli] could not load global options: unable to read macaroon path (check the network setting!): open /home/operator/.lnd/data/chain/bitcoin/testnet4/admin.macaroon: no such file or directory',
  '[lncli] rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp 10.8.0.3:10009: connect: connection refused"',
];

for (const msg of LNCLI_ERRORS) {
  test(`n90-privacy-nostr-1: a stranger's tip callback does not read lncli's error (${msg.slice(0, 40)}...)`, async () => {
    const z = await serveZapAddresses({ publicHost: 'zap.example', names: ['bob'], secret: schnorr.utils.randomSecretKey(), curve,
      invoice: async () => { throw new Error(msg); }, lookup: async () => ({ settled: false }), publish: async () => {}, watchMs: 3600000, log: () => {} });
    try {
      const r = await fetch(`http://127.0.0.1:${z.port}/lnurlp/bob/cb?amount=1000`, { headers: { 'x-forwarded-for': '203.0.113.9' } });
      const j = await r.json();
      console.log('  stranger read:', JSON.stringify(j));
      assert.equal(j.status, 'ERROR');
      assert.doesNotMatch(String(j.reason), /\/home\/|macaroon|lnddir|\d+\.\d+\.\d+\.\d+:\d+|lncli|rpc error/,
        `the stranger read the operator's LND internals: ${j.reason}`);
    } finally { await z.close(); }
  });
}
