// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB H-08 (kanban #4855): at the first start the node logged the operator pairing URI (a token with the read, vote and config
// scopes) and the owner claim code - to the journal or node.log, which keep them long after the pairing or the claim. Both are
// secrets: they belong in their 0600 files beside the database, and the log says where those files are, never what is in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createOperatorTokens } from '../src/operator-tokens.js';
import { createOwner } from '../src/owner.js';

const verify = (sig, msg, key) => schnorr.verify(sig, msg, key);

test('H-08: the first start logs no pairing token, only where the pairing file is', () => {
  let l = []; const said = [];
  const store = { read: () => l, write: (x) => { l = JSON.parse(JSON.stringify(x)); } };
  const t = createOperatorTokens({ store, log: (x) => said.push(x), pairingPath: '/var/arena/node.db.operator-pairing' });
  const first = t.first('https://seat.example');
  assert.ok(first && /^[0-9a-f]{64}$/.test(first.token), 'the pairing token is still minted and handed to the caller');
  const all = said.join('\n');
  console.log('  LOGGED:', JSON.stringify(said));
  assert.equal(all.includes(first.token), false, 'the token is not in the log');
  assert.equal(all.includes(first.uri), false, 'the pairing URI is not in the log');
  assert.match(all, /\/var\/arena\/node\.db\.operator-pairing/, 'the log names the file');
  // with no file named (an in-memory store) the log still carries no token
  const said2 = [];
  const t2 = createOperatorTokens({ store: { read: () => [], write: () => {} }, log: (x) => said2.push(x) });
  const f2 = t2.first('https://seat.example');
  assert.equal(said2.join('\n').includes(f2.token), false);
});

test('H-08: a node with no owner logs no claim code, only where the claim file is', () => {
  const m = { owner: null, code: null }; const said = [];
  createOwner({ store: { read: () => m.owner, write: (o) => { m.owner = o; }, writeCode: (c) => { m.code = c; }, codePath: '/var/arena/node.db.owner-claim' },
    verify, node: 'ab'.repeat(32), nowMs: () => 1_000_000, log: (x) => said.push(x) });
  assert.match(m.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/, 'the claim code is still written to its file');
  const all = said.join('\n');
  console.log('  LOGGED:', JSON.stringify(said));
  assert.equal(all.includes(m.code), false, 'the claim code is not in the log');
  assert.match(all, /\/var\/arena\/node\.db\.owner-claim/, 'the log names the file');
});
