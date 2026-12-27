// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074, the page's side for a market order (docs/regression/up-or-down.md): the hosting seat is dead while the order goes in - a proxy answers 502
// for it, or nothing answers. The entry and its locks go to every seat of the round, so the order is placed on the living ones without a wait.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { submitPick, orderPlacedSeats } from '../src/market.js';
import { entryFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';

const b32 = (n) => new Uint8Array(32).fill(n), b33 = () => new Uint8Array(33).fill(2), ID = b32(0x77), DEAD = 'http://seat-1', SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => `http://seat-${n}`);
const fields = (kind, amountMsat) => ({ paymentImage: { kind, bytes: kind === 'point' ? b33() : b32(8) }, amountMsat, claimPk: b33(), refundPk: b33(), expiration: 300 });
for (const [what, dead] of [['a proxy answers 502', async () => ({ status: 502, ok: false, text: async () => '<html>Bad gateway</html>' })], ['nothing answers', () => new Promise(() => {})]])
  test(`#6074 the hosting seat is dead, ${what}: the order is placed on the six others`, async () => {
    const round = { gameId: b32(4), simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, id: ID, custody: 'FEDERATION', federationId: b32(9), stakeMsat: 0n };
    const entry = { ...entryFor(round, { seed: b32(3), curve: pageCurve, random: () => b32(5), pick: 0 }), roundId: ID, sessionPubkey: b32(6) }, took = [];
    const fetcher = async (url) => { const u = new URL(url); if (u.origin === DEAD) return dead(); took.push(u.host + u.pathname); return { status: 201, ok: true, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) }; };
    const lock = { fields: fields('point', 99000n), feeLock: { fields: fields('hash', 1000n) }, accepted: Promise.resolve({}) }, t0 = Date.now();
    const sent = await submitPick({ entry, stakeLock: lock, nodes: SEATS, fetcher, placedSeats: orderPlacedSeats(SEATS.length) });
    assert.equal(sent.ok, true, sent.why); assert.notEqual(sent.first, DEAD); assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
    for (let i = 0; i < 100 && took.filter((x) => x.endsWith('/fee-lock')).length < 6; i++) await new Promise((r) => setTimeout(r, 50));
    for (const door of ['/entry', '/lock', '/fee-lock']) assert.equal(new Set(took.filter((x) => x.endsWith(door))).size, 6, door);
  });
// kanban #6087: the page said "placed" once ONE of seven seats held the order's locks; closed then, the tab left an order that never trades and a stake that waits
// for its lock's expiry
const live = []; afterEach(() => { for (const x of live) x.over = true; });   // the locks still being handed on land, and the file ends
const order = async (lockAt, o = {}) => {
  const me = { over: false }; live.push(me);
  const round = { gameId: b32(4), simCoreHash: b32(0), configHash: b32(0), networkId: NETWORK_ID_REGTEST, id: ID, custody: 'FEDERATION', federationId: b32(9), stakeMsat: 0n };
  const entry = { ...entryFor(round, { seed: b32(3), curve: pageCurve, random: () => b32(5), pick: 0 }), roundId: ID, sessionPubkey: b32(6) }, asks = {}, yes = (ok) => ({ status: ok ? 201 : 409, ok, text: async () => (ok ? '' : 'not yet'), arrayBuffer: async () => new ArrayBuffer(0) });
  const fetcher = async (url) => { const u = new URL(url), i = Number(u.host.split('-')[1]); if (u.pathname !== '/lock') return yes(true); asks[i] = (asks[i] || 0) + 1; return yes(me.over || lockAt(i, asks[i])); };
  return submitPick({ entry, stakeLock: { fields: fields('point', 99000n), feeLock: { fields: fields('hash', 1000n) }, accepted: Promise.resolve({}) }, nodes: SEATS, fetcher, ...o });
};
test('#6087 an order of a seven-seat round is placed at three seats, not at one or two', async () => {
  assert.deepEqual([1, 3, 4, 7, 14].map(orderPlacedSeats), [1, 1, 2, 3, 5]);
  assert.equal((await order((i) => i <= 3, { placedSeats: orderPlacedSeats(7) })).ok, true);
  const two = await order((i, n) => i <= 2 || (i === 5 && n > 1), { placedSeats: orderPlacedSeats(7) });
  assert.equal(two.ok, false, 'placed with two seats'); assert.match(two.why, /^2 seats hold the order's locks yet/); assert.equal(await two.placing, true, 'and placed when the third has them');
});
test('#6087 seats that do not run the round, and one seat under two addresses, do not make an order placed', async () => {
  const seatKey = (n) => ({ 1: 'a', 2: 'a', 3: 'b', 5: 'c' })[n.split('-')[1]] || null, on = { placedSeats: 3, seatKey }, held = [];
  assert.equal((await order((i, n) => i !== 5 || n > 1, { ...on, onHolding: (n) => held.push(n) })).ok, false); assert.equal(Math.max(...held), 2); assert.equal((await order(() => true, on)).ok, true);
});
test('#6087 a stake of another game is taken as before, at the first seat', async () => { assert.equal((await order((i) => i === 4)).ok, true); });
