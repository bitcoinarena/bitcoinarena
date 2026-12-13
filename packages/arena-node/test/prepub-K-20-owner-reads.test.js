// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PREPUB K-20 (kanban #4876): unauthenticated GET /owner/* routes revealed the dev clients' balances (/owner/dev, an expensive uncached read,
// and /owner/dev/donations), held payouts and theft escrows, the machine (GET /owner/version) and the claim file's full path with the OS user
// name (GET /owner before a claim). Those reads now take the owner's signed request (X-Arena-Owner-Read, action "read", args { path }) or an
// operator read token; the public pages keep what they read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ownerSecretFromSeed, createOwner, signOwnerRequest } from '../src/owner.js';
import { createOperatorTokens } from '../src/operator-tokens.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ownerReadAllowed, publicClaimFile, OWNER_READ_PATHS, OWNER_READ_HEADER } from '../src/owner-read.js';

const SRC = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const PAGE = readFileSync(new URL('../pages/owner.html', import.meta.url), 'utf8');

test('K-20 the server answers the owner\'s reads only through ownerReadAllowed', () => {
  for (const p of OWNER_READ_PATHS) assert.ok(SRC.includes(`'${p}'`), p);
  assert.match(SRC, /OWNER_READ_PATHS\.includes\(url\.pathname\) && !readOk\)/);
  assert.match(SRC, /const readOk = [^\n]*ownerReadAllowed\(\{ headers: req\.headers, path: url\.pathname, owner, operatorTokens \}\)/);
  const v = SRC.slice(SRC.indexOf("url.pathname === '/owner/version'"), SRC.indexOf("url.pathname === '/owner/version'") + 900);
  assert.match(v, /machine: readOk \? machineOf\(\{ chain \}\) : undefined/);
  assert.match(SRC, /claimFile: st\.claimFile && !readOk \? publicClaimFile\(st\.claimFile\) : st\.claimFile/);
});

test('K-20 the owner page signs its reads of those doors', () => {
  assert.match(PAGE, /const OWNER_READS = \['\/owner\/dev', '\/owner\/dev\/donations', '\/owner\/held-payouts', '\/owner\/theft-held'\]/);
  assert.match(PAGE, /'x-arena-owner-read': JSON\.stringify\(await signed\('read', \{ path: p\.split\('\?'\)\[0\] \}\)\)/);
  assert.ok(!/fetch\(at\('\/owner\/dev'\), \{ cache: 'no-store' \}\)/.test(PAGE), 'no unsigned fetch of /owner/dev');
});

test('K-20 ownerReadAllowed: the owner\'s signature for that path, once; another path, another key, a replay or none: no', () => {
  const NODE = 'ab'.repeat(32);
  const sign = (m, s) => schnorr.sign(m, s), pubkeyOf = (s) => schnorr.getPublicKey(s);
  const ownerSecret = ownerSecretFromSeed(new Uint8Array(32).fill(3)), other = ownerSecretFromSeed(new Uint8Array(32).fill(4));
  const kept = { owner: { pubkey: toHex(pubkeyOf(ownerSecret)), claimedAtMs: 1 } };
  const owner = createOwner({ store: { read: () => kept.owner, write: (o) => { kept.owner = o; }, writeCode: () => {} }, verify: (s, m, k) => schnorr.verify(s, m, k), node: NODE });
  const read = (path, secret = ownerSecret) => signOwnerRequest({ node: NODE, action: 'read', args: { path }, secret, sign, pubkeyOf });
  const h = (req) => ({ [OWNER_READ_HEADER]: JSON.stringify(req) });
  assert.equal(ownerReadAllowed({ headers: {}, path: '/owner/dev', owner }), false, 'no header');
  const good = read('/owner/dev');
  assert.equal(ownerReadAllowed({ headers: h(good), path: '/owner/dev', owner }), true);
  assert.equal(ownerReadAllowed({ headers: h(good), path: '/owner/dev', owner }), false, 'a signature is used once');
  assert.equal(ownerReadAllowed({ headers: h(read('/owner/held-payouts')), path: '/owner/dev', owner }), false, 'signed for another door');
  assert.equal(ownerReadAllowed({ headers: h(read('/owner/dev', other)), path: '/owner/dev', owner }), false, 'not the owner');
  assert.equal(ownerReadAllowed({ headers: { [OWNER_READ_HEADER]: 'not json' }, path: '/owner/dev', owner }), false);
});

test('K-20 an operator token with the read scope opens the reads; a vote-only token does not', () => {
  let kept = { tokens: [] };
  const tokens = createOperatorTokens({ store: { read: () => kept, write: (x) => { kept = x; } } });
  const read = tokens.mint(['read']), vote = tokens.mint(['vote']);
  assert.equal(ownerReadAllowed({ headers: { authorization: `Bearer ${read.token}` }, path: '/owner/dev', operatorTokens: tokens }), true);
  assert.equal(ownerReadAllowed({ headers: { authorization: `Bearer ${vote.token}` }, path: '/owner/dev', operatorTokens: tokens }), false);
});

test('K-20 the claim file a stranger sees names no OS user', () => {
  assert.equal(publicClaimFile('/home/alice/.bitcoinarena/node.db.owner-claim', '/home/alice'), '~/.bitcoinarena/node.db.owner-claim');
  assert.equal(publicClaimFile('/Users/bob/x/node.db.owner-claim', '/nowhere'), '~/x/node.db.owner-claim');
  assert.equal(publicClaimFile('C:\\Users\\carol\\arena\\c', '/nowhere'), '~\\arena\\c');
  assert.equal(publicClaimFile(null), null);
});
