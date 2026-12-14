// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q92 outsider-client 1: a deposit invoice made by a listed Lightning gateway is shown (and handed to the player's
// NWC / WebLN wallet) without checking that it is an invoice of the federation's network. A testnet4 federation's deposit
// must be an lntb invoice; a gateway that answers the LNv2 receive with a MAINNET (lnbc) invoice over the contract's payment
// hash and amount has it shown as the deposit to pay - a player whose connected wallet is a mainnet wallet pays real sats,
// which the gateway settles after funding the incoming contract with test e-cash.
// SAFE BEHAVIOUR: depositOffer never hands an invoice of another network to onDeposit / the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as pl from '../src/page-lock.js';

// the BOLT11 specification's own mainnet example (lnbc, 2500u)
const MAINNET = 'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';
const GW = 'https://gw.example/';

test('q92-1: a listed gateway\'s mainnet invoice is not offered as a testnet deposit', async () => {
  const shown = [];
  const client = {
    gateways: async () => JSON.stringify([GW]),
    receive: async () => JSON.stringify({ invoice: MAINNET, operation: 'op-1' }),
    awaitReceive: () => new Promise(() => {}),
  };
  let d = null, why = null;
  try {
    d = await pl.depositOffer({ client, stakeMsat: 100000n, onDeposit: (x) => shown.push(x.invoice) }).invoice(250000000n);
  } catch (e) { why = e.message; }
  console.log(`deposit offered: ${d ? d.invoice.slice(0, 12) + '...' : 'none'} (${why || 'no refusal'}); shown to the page: ${shown.map((s) => s.slice(0, 6)).join(',') || 'nothing'}`);
  assert.ok(!shown.some((s) => /^lnbc(?!rt)/i.test(s)), 'a mainnet (lnbc) invoice was handed to the page as the testnet deposit to pay');
  assert.ok(!(d && /^lnbc(?!rt)/i.test(d.invoice)), 'depositOffer answered a mainnet invoice for a testnet4 federation');
});
