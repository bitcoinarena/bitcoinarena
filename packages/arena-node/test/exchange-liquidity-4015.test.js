// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4015: the seats' e-cash exchange liquidity is topped up when a federation's client runs low, and the owner is told when it cannot be
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepPass, targetsOf } from '../tools/exchange-liquidity-keeper.mjs';

const F1 = '337ae01ad1e9bb35b5628faad3457e62d69d036efe8a34bcfc20cb31b42bb75e';
const F2 = 'b18947f085d40df3ce4bc8ac64df9c45256223e88fe7fdbdebf3eae13fb10b73';

function fakeIo({ holds, fundOk = () => true, receiveState = 'Success' }) {
  const did = { funded: [], minted: [], received: [], signals: [], used: [] };
  const pool = [];
  const io = {
    offer: async (seat, fed) => { if (holds[`${seat}|${fed}`] === undefined) throw new Error('seat silent'); return BigInt(holds[`${seat}|${fed}`]) * 1000n; },
    fund: async (fed, gw, sat) => { did.funded.push([fed, gw, sat]); return fundOk(gw) ? { ok: true } : { ok: false, why: `${gw} could not pay` }; },
    mint: async (fed, msat) => { did.minted.push([fed, msat]); const n = { file: `n${did.minted.length}`, ecash: `fedimint${did.minted.length}`, msat }; pool.push(n); return n; },
    leftovers: async () => [],
    receive: async (dataDir, ecash) => { did.received.push([dataDir, ecash]); return { state: receiveState, msat: 0n }; },
    markUsed: async (file) => { did.used.push(file); },
    signal: async (text) => { did.signals.push(text); },
  };
  return { io, did, pool };
}

test('targetsOf: one client directory is one target, however many seats share it', () => {
  const t = targetsOf([
    { federation: F1, dataDir: '/c/home', seats: ['http://s1'] },
    { federation: F1, dataDir: '/c/home', seats: ['http://s2'] },
    { federation: F2, dataDir: '/c/s1/b1', seats: ['http://s1'] },
  ]);
  assert.equal(t.length, 2);
  assert.deepEqual(t.find((x) => x.dataDir === '/c/home').seats, ['http://s1', 'http://s2']);
});

test('the measured 2026-11-29 case: 28 sat in 337ae01a -> funded over LN, minted, reissued into the seat client; a full target is left alone', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1'] }, { federation: F2, dataDir: '/c/b', seats: ['http://s1'] }]);
  const { io, did } = fakeIo({ holds: { [`http://s1|${F1}`]: 28, [`http://s1|${F2}`]: 30000 } });
  const state = {};
  const r = await keepPass({ targets, io, gateways: ['A', 'B'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 });
  assert.equal(did.funded.length, 1); assert.equal(did.funded[0][0], F1); assert.equal(did.funded[0][2], 25000 - 28 + 100);
  assert.deepEqual(did.minted, [[F1, (25000n - 28n) * 1000n]]);
  assert.deepEqual(did.received, [['/c/home', 'fedimint1']]);
  assert.deepEqual(did.used, ['n1']);
  assert.equal(r.find((x) => x.federation === F1).did, 'topped up');
  assert.equal(r.find((x) => x.federation === F2).did, 'enough');
  assert.equal(did.signals.length, 0);
});

test('every gateway fails: nothing minted, the owner gets one Signal, not again within the hour, and "resolved" once it is back', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1'] }]);
  const state = {};
  let a = fakeIo({ holds: { [`http://s1|${F1}`]: 28 }, fundOk: () => false });
  let r = await keepPass({ targets, io: a.io, gateways: ['A', 'B'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 });
  assert.deepEqual(a.did.funded.map((x) => x[1]), ['A', 'B']);
  assert.equal(a.did.minted.length, 0);
  assert.equal(r[0].did, 'cannot top up');
  assert.equal(a.did.signals.length, 1); assert.match(a.did.signals[0], /337ae01a.*28 sat/);
  a = fakeIo({ holds: { [`http://s1|${F1}`]: 28 }, fundOk: () => false });
  await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 + 600000 });
  assert.equal(a.did.signals.length, 0, 'no repeat within the hour');
  a = fakeIo({ holds: { [`http://s1|${F1}`]: 24000 } });
  await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, state, nowMs: 1e12 + 900000 });
  assert.equal(a.did.signals.length, 1); assert.match(a.did.signals[0], /resolved/);
});

test('the day cap: no more than daySat is bought in 24 h, the rest is an alert', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1'] }]);
  const state = {};
  const a = fakeIo({ holds: { [`http://s1|${F1}`]: 0 } });
  await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, daySat: 30000, state, nowMs: 1e12 });
  assert.equal(a.did.funded.length, 1);
  const b = fakeIo({ holds: { [`http://s1|${F1}`]: 0 } });
  const r = await keepPass({ targets, io: b.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, daySat: 30000, state, nowMs: 1e12 + 3600000 });
  assert.equal(b.did.funded.length, 0);
  assert.equal(r[0].did, 'cannot top up'); assert.match(r[0].why, /day cap/);
  assert.equal(b.did.signals.length, 1);
});

test('no seat answers for a target: nothing is bought, it is reported (not guessed as empty)', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1', 'http://s2'] }]);
  const a = fakeIo({ holds: {} });
  const r = await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.equal(a.did.funded.length, 0);
  assert.equal(r[0].did, 'unread');
});

test('a note minted before a crash is reissued first, before anything new is bought', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1'] }]);
  const a = fakeIo({ holds: { [`http://s1|${F1}`]: 0 } });
  a.io.leftovers = async (fed) => (fed === F1 ? [{ file: 'old', ecash: 'fedimintold', msat: 25000000n }] : []);
  const r = await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.deepEqual(a.did.received, [['/c/home', 'fedimintold']]);
  assert.deepEqual(a.did.used, ['old']);
  assert.equal(a.did.funded.length, 0);
  assert.equal(r[0].did, 'topped up');
});

test('a reissue the federation rejects keeps the note file and alerts', async () => {
  const targets = targetsOf([{ federation: F1, dataDir: '/c/home', seats: ['http://s1'] }]);
  const a = fakeIo({ holds: { [`http://s1|${F1}`]: 0 }, receiveState: 'Rejected' });
  const r = await keepPass({ targets, io: a.io, gateways: ['A'], lowSat: 8000, fillSat: 25000, state: {}, nowMs: 1e12 });
  assert.equal(a.did.used.length, 0);
  assert.equal(r[0].did, 'cannot top up');
  assert.equal(a.did.signals.length, 1);
});
