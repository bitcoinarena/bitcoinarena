// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4786 (wf20 d2-outsider-installer-2): POST /reach-check (reach-check.js) counts REACH_PER_MINUTE per EXACT address and REACH_ALL_PER_MINUTE (60)
// for all callers, first come first served. One stranger host on one IPv6 /64 asks from 10 of its addresses (6 each) and the seat's whole
// minute is gone: every installer that asks it next is refused 429. The installer (arena-installer reach.js checkDirect -> askSeats)
// counts a 429 as "no seat could be asked", says reached: false, and the wizard picks a tunnel instead of direct (defaultReach); the
// Lightning step (lnd-setup.js) writes LND with no externalip, so a gateway installed meanwhile is never announced on its public address.
//
// Safe behaviour: one IPv6 /64 is one asker for the per-address count, so a stranger's own /64 cannot use up the minute every new node shares.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReachCheck, REACH_ALL_PER_MINUTE, REACH_PER_MINUTE } from '../src/reach-check.js';
import { checkDirect, defaultReach } from '../../arena-installer/src/reach.js';

const reqFrom = (remoteAddress) => ({ socket: { remoteAddress }, headers: {} });

test('one stranger\'s IPv6 /64 does not use up the seat\'s reach checks for every new node', async () => {
  const t = 1_000_000;
  const door = createReachCheck({ nowMs: () => t, connectBack: async () => ({ reached: true, ms: 3 }) });
  // the stranger: addresses 2a01:4f8:c0c:1234::1 .. ::a of his one /64
  let took = 0;
  for (let a = 1; a <= REACH_ALL_PER_MINUTE / REACH_PER_MINUTE; a++)
    for (let i = 0; i < REACH_PER_MINUTE; i++) if ((await door(reqFrom(`2a01:4f8:c0c:1234::${a.toString(16)}`), { port: 443, nonce: 'x'.repeat(20) })).status === 200) took++;
  // an honest installer on its own public IPv4 runs the direct check against this seat
  const port = 40000 + Math.floor(Math.random() * 20000);
  const fetcher = async (u, o) => {
    if (String(u).endsWith('/reach-check')) {
      const r = await door(reqFrom('203.0.113.77'), JSON.parse(o.body));
      return { status: r.status, json: async () => r.body };
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  const c = await checkDirect({ port, seats: ['https://seat-1.example'], fetcher, want: 1, ifaces: {}, sh: async () => ({ ok: false }) });
  assert.ok(took < REACH_ALL_PER_MINUTE, `one /64 took ${took} of the seat's ${REACH_ALL_PER_MINUTE} reach checks this minute; the honest installer then got HTTP ${c.answers[0].status} (${c.answers[0].why}), diagnosis ${c.diagnosis.cause}, chosen reach ${defaultReach(c)}`);
  assert.equal(c.answers[0].status, 200, `the honest installer is answered (got HTTP ${c.answers[0].status}: ${c.answers[0].why}); diagnosis ${c.diagnosis.cause}, chosen reach ${defaultReach(c)}`);
});

test('kanban #4786: the /64s of one IPv6 /48 share a cap; IPv4 askers and other /48s are unaffected', async () => {
  const { REACH_PER_48_PER_MINUTE } = await import('../src/reach-check.js');
  const door = createReachCheck({ nowMs: () => 0, connectBack: async () => ({ reached: true, ms: 3 }) });
  const ask = (ip) => door(reqFrom(ip), { port: 443, nonce: 'y'.repeat(20) });
  let took = 0;
  for (let n = 0; n < 10; n++) for (let i = 0; i < REACH_PER_MINUTE; i++) if ((await ask(`2a01:4f8:c0c:${n.toString(16)}::1`)).status === 200) took++;
  assert.equal(took, REACH_PER_48_PER_MINUTE, 'one /48 takes at most its share');
  assert.equal((await ask('2a01:4f8:c0d::1')).status, 200, 'another /48 is answered');
  assert.equal((await ask('203.0.113.9')).status, 200, 'an IPv4 asker is answered');
});
