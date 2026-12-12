// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4682 (wf20 d1-pat-hosting-1, way around the #4520/#4525 fix): GET /hosting/ready now counts an asker by its /64 and gives one /48 at most
// READY_PER_NET (300) a minute - but READY_ALL (1200) is still one pool for the whole node, and asks for a REAL round this node hosts (the round
// id and its hoster ranks are public) are counted in it, not in the junk limiter. Four IPv6 /48s (five /64s each) take the whole minute, every
// minute: the round's other seats' hoster-rank probes (#4407 lookAtHosters: anything but 200 is a miss, put in their HOSTING stall note) and
// the player's page get 429. Safe: a handful of networks cannot shut the ready door of a round's hoster for its seats and players.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createHostingDoors, READY_PER_ASKER, READY_ALL, READY_PER_NET } from '../src/hosting-doors.js';

const sha = (b) => createHash('sha256').update(b).digest('hex');

test('kanban #4682: four /48s asking a real round cannot shut /hosting/ready for the round\'s seats and players', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf20-d1-1-'));
  const client = Buffer.from('<!doctype html><title>hosted</title>');
  writeFileSync(join(dir, 'client.html'), client);
  const gameId = new Uint8Array(32).fill(7);
  const gameHex = Buffer.from(gameId).toString('hex');
  const hosted = new Map([[gameHex, { manifest: { clients: [Buffer.from(sha(client), 'hex')] }, clientUrls: [pathToFileURL(join(dir, 'client.html')).href] }]]);
  const secret = new Uint8Array(32).fill(0x31), nodePubkey = schnorr.getPublicKey(secret);
  const realRound = 'ab'.repeat(32);
  let now = 1_800_000_000_000;
  const doors = createHostingDoors({
    roundOf: (rid) => (Buffer.from(rid).toString('hex') === realRound ? { protocolVersion: 41, gameId } : null),
    hosted, committeeOf: () => ({ ok: true, committee: [{ pubkey: nodePubkey }] }), nodePubkey,
    sign: (d) => schnorr.sign(d, secret), ownAddress: () => 'https://node1.example.com', env: {}, nowMs: () => now,
  });
  const reqFrom = (ip) => ({ socket: { remoteAddress: ip }, headers: { host: 'node1.example.com' } });
  const ask = (ip) => doors.ready(reqFrom(ip), { round: realRound, nonce: randomBytes(32).toString('hex') });
  assert.equal(ask('203.0.113.9').status, 200);
  // the stranger: 4 IPv6 /48s, READY_PER_NET / READY_PER_ASKER /64s in each, every ask for the public round id
  const nets = Math.ceil(READY_ALL / READY_PER_NET), perNet = Math.ceil(READY_PER_NET / READY_PER_ASKER);
  for (let minute = 0; minute < 3; minute++) {
    let took = 0;
    for (let n = 0; n < nets; n++) for (let s = 0; s < perNet; s++) for (let i = 0; i < READY_PER_ASKER; i++) {
      if (ask(`2001:db8:${(0x100 + n).toString(16)}:${(s + 1).toString(16)}::1`).status === 200) took++;
    }
    const seat = ask('198.51.100.20'), player = ask('192.0.2.77');
    // a drawn prober's step 2 of the daily hosting test (hosting-test.js: anything but 200 is a FAILED step, a passed=0 attest)
    const prober = doors.ready(reqFrom('198.51.100.30'), { game: gameHex, nonce: randomBytes(32).toString('hex') });
    console.log(`minute ${minute}: stranger ${took} asks answered 200 from ${nets} /48s; seat probe ${seat.status} ${seat.body.why || ''}; player ${player.status}; drawn prober step 2 ${prober.status}`);
    assert.equal(prober.status, 200, `minute ${minute}: a drawn prober's step-2 ready ask is refused (the daily test fails): ${JSON.stringify(prober.body)}`);
    assert.equal(seat.status, 200, `minute ${minute}: a round seat's hoster-rank probe is refused (a HOSTING miss): ${JSON.stringify(seat.body)}`);
    assert.equal(player.status, 200, `minute ${minute}: the player's page is refused: ${JSON.stringify(player.body)}`);
    now += 61_000;
  }
});
