// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r100 census-1 (find-only): GET /hosting/ready and GET /hosting/client share ONE node-wide limiter (READY_ALL = 1200 a minute) keyed
// by the full asker address. A stranger with 20 addresses (one IPv6 /64 holds 2^64 of them) spends it, and every other asker - the player's
// frontend asking rank 1 before it navigates, and a drawn prober at step 2 of the daily hosting test (whose 429 is a FAILED step, not "busy") -
// gets 429 for the rest of the minute, every minute. Safe: one network cannot shut the ready door for everybody else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createHostingDoors, READY_PER_ASKER, READY_ALL } from '../src/hosting-doors.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('r100-census-1: one /64 spending READY_ALL does not shut /hosting/ready for an honest prober elsewhere', () => {
  const dir = mkdtempSync(join(tmpdir(), 'r100-census-1-'));
  const bytes = Buffer.from('<!doctype html><title>c</title>');
  writeFileSync(join(dir, 'client.html'), bytes);
  const game = 'ab'.repeat(32);
  const hosted = new Map([[game, { manifest: { clients: [fromHex(sha(bytes))] }, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] }]]);
  const sk = randomBytes(32), pk = schnorr.getPublicKey(sk);
  const doors = createHostingDoors({ hosted, roundOf: () => null, committeeOf: () => ({ ok: false }), nodePubkey: pk, sign: (d) => schnorr.sign(d, sk),
    ownAddress: () => 'https://node.example', env: {} });
  const req = (ip) => ({ socket: { remoteAddress: ip }, headers: {} });
  const ask = (ip) => doors.ready(req(ip), { game, nonce: randomBytes(32).toString('hex') });
  // the honest prober works before
  assert.equal(ask('203.0.113.7').status, 200);
  // the attacker: addresses of one IPv6 /64, each at its own per-asker cap
  const n = Math.ceil(READY_ALL / READY_PER_ASKER);
  for (let i = 1; i <= n; i++) for (let k = 0; k < READY_PER_ASKER; k++) ask(`2001:db8:dead:beef::${i.toString(16)}`);
  const honest = ask('198.51.100.9');
  assert.equal(honest.status, 200, `an honest prober on another network is refused: ${honest.status} ${JSON.stringify(honest.body)}`);
});
