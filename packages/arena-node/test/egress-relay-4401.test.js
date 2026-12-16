// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createPeerDialer } from '../src/peer-dial.js';
import { createEgressRelay } from '../src/egress-relay.js';

const v4 = (...octets) => octets.join('.');
const privateAnswers = [
  v4(127, 0, 0, 1), v4(10, 0, 0, 1), v4(169, 254, 1, 1), v4(100, 64, 0, 1),
  '::1', 'fc00::1', 'fe80::1', '::ffff:7f00:1', '::ffff:a00:1', '::ffff:a9fe:101',
];

test('the relay refuses private literals before consulting the census', async () => {
  let checks = 0;
  const door = createEgressRelay({ env: {}, heldTarget: () => { checks++; return true; } });
  for (const host of privateAnswers) {
    let reply;
    await door.handle({ url: '/egress-relay?host=' + encodeURIComponent(host) }, { end: s => { reply = s; } });
    assert.match(reply, /^HTTP\/1\.1 400 /);
  }
  assert.equal(checks, 0);
});

test('direct relay carries reject private DNS answers even when the seat lookup allows them', async t => {
  // Exercise the lookup that net.connect actually gets without opening any sockets.
  t.mock.method(net, 'connect', ({ host, lookup }) => {
    const socket = new net.Socket();
    queueMicrotask(() => lookup(host, { all: true }, err => {
      if (err) socket.destroy(err);
      else socket.emit('connect');
    }));
    return socket;
  });
  const host = 'peer.example';
  const publicAnswer = { address: v4(8, 8, 8, 8), family: 4 };
  for (const address of privateAnswers) {
    const answers = [publicAnswer, { address, family: net.isIP(address) }];
    let single = true;
    const d = createPeerDialer({ proxies: 'off', lookup: (h, opts, cb) => {
      if (single) cb(null, address, net.isIP(address));
      else cb(null, answers);
    } });
    const target = { host, port: 443, tls: false, noRelay: true, noFallback: true };
    await assert.rejects(d.dial(target), { code: 'EARENA_INTERNAL_ADDRESS' });
    single = false;
    await assert.rejects(d.dial(target), { code: 'EARENA_INTERNAL_ADDRESS' });
    (await d.dial({ ...target, noFallback: false })).destroy();
    answers.pop();
    (await d.dial(target)).destroy();
  }
});
