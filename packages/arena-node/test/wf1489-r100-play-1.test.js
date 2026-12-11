// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r100-find-play-1: GET /hosting/ready is held to READY_ALL asks a minute IN ALL, counted before the round is even looked up.
// A stranger who spreads junk asks over 20 addresses (one IPv6 /64 is enough: each address is its own asker) uses up the whole minute,
// and every honest ask - the round's other seats probing hoster ranks 1-3 (#4407, a miss goes into their HOSTING stall note) and the
// player's page asking rank 1 before it navigates (#3979) - is answered 429. Safe behaviour: a stranger's junk asks cannot take away the
// node's signed ready answer from a fresh asker for a round it really hosts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createHostingDoors, READY_PER_ASKER, READY_ALL } from '../src/hosting-doors.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('#1489 r100-play-1: junk /hosting/ready asks from one /64 cannot shut the ready answer for a round the node hosts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'r100-play-1-'));
  const client = Buffer.from('<!doctype html><title>hosted</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const gameId = new Uint8Array(32).fill(7);
  const gameHex = Buffer.from(gameId).toString('hex');
  const hosted = new Map([[gameHex, { manifest: { clients: [Buffer.from(sha(client), 'hex')] }, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] }]]);
  const secret = new Uint8Array(32).fill(0x31), nodePubkey = schnorr.getPublicKey(secret);
  const realRound = 'ab'.repeat(32);
  const doors = createHostingDoors({
    roundOf: (rid) => (Buffer.from(rid).toString('hex') === realRound ? { protocolVersion: 40, gameId } : null),
    hosted, committeeOf: () => ({ ok: true, committee: [{ pubkey: nodePubkey }] }), nodePubkey,
    sign: (d) => schnorr.sign(d, secret), ownAddress: () => 'https://node1.example.com', env: {},
  });
  const reqFrom = (ip) => ({ socket: { remoteAddress: ip }, headers: { host: 'node1.example.com' } });
  // honest baseline
  const first = doors.ready(reqFrom('203.0.113.9'), { round: realRound, nonce: randomBytes(32).toString('hex') });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  // the stranger: READY_ALL junk asks over addresses of ONE /64 (made-up round ids, each answered 404 - but counted first)
  const askers = Math.ceil(READY_ALL / READY_PER_ASKER);
  let taken = 0;
  for (let a = 0; a < askers; a++) for (let i = 0; i < READY_PER_ASKER; i++) {
    const r = doors.ready(reqFrom(`2001:db8:1:2::${(a + 1).toString(16)}`), { round: randomBytes(32).toString('hex'), nonce: randomBytes(32).toString('hex') });
    if (r.status === 404) taken++;
  }
  console.log(`stranger: ${taken} junk asks answered 404 from ${askers} addresses of one /64`);
  // a seat of the round (another address) probes this hoster rank, and a player's page asks before it navigates
  const seat = doors.ready(reqFrom('198.51.100.20'), { round: realRound, nonce: randomBytes(32).toString('hex') });
  const player = doors.ready(reqFrom('192.0.2.77'), { round: realRound, nonce: randomBytes(32).toString('hex') });
  console.log(`seat probe: ${seat.status} ${seat.body.why || ''}; player page: ${player.status} ${player.body.why || ''}`);
  assert.equal(seat.status, 200, `a round seat's hoster probe is refused after a stranger's junk asks: ${JSON.stringify(seat.body)}`);
  assert.equal(player.status, 200, `the player's page is refused after a stranger's junk asks: ${JSON.stringify(player.body)}`);
});
