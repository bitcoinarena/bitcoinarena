// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6968: a reserve payout whose start epoch seats no gateway goes through one of the next epoch that does (rulings #4359, #4471), read alike by every guardian seat, and is paid once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PAYOUT, SEATING_SETTLED_BLOCKS, PLAN_EXPIRY_BLOCKS, createReservePayouts } from '../src/reserve-payout.js';
import { usePriceFrontTableForTest } from '../../arena-protocol/src/price-front-cutover.js';
import { world, GW, PROPOSAL } from './reserve-payout-fixture.js';

const NODE = '5e'.repeat(32), SEATED = [{ node: NODE, url: GW.url, lightningPublicKey: GW.lightningPublicKey }], START = 500, E0 = 2;   // floor(500 / 144) - 1
const EVIL = { ...GW, url: 'https://evil.example/', lightningPublicKey: '02' + '01'.repeat(32), modulePublicKey: '03' + 'ee'.repeat(32) };
/** The first height a payout reads the seating of epoch `e` at, where it is not its own. */
const readFrom = (e) => (e + 1) * 144 + SEATING_SETTLED_BLOCKS;
/** server.js's own seatingKeepFrom over a payout module. */
const keepFrom = (payouts, book = {}) => { const S = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), i = S.indexOf('    const seatingKeepFrom = (epoch) => {'), j = S.indexOf('\n    };\n', i) + 8; assert.ok(i > 0 && j > i);
  return new Function('round', 'reservePayouts', 'fundingBook', `${S.slice(i, j)}; return seatingKeepFrom;`)({ db: { prepare: () => ({ all: () => [] }) } }, payouts, book); };
const above = (name, f) => test(name, async () => { usePriceFrontTableForTest({ regtest: 0, testnet4: 0, mainnet: 0 }); try { await f(); } finally { usePriceFrontTableForTest(null); } });
/** Seven guardian seats; `held(i, epoch)` what seat i holds of an epoch's seating. */
const seven = (held) => { const w = world({ more: (i) => ({ seatedGatewaysOf: (fid, e) => held(i, e) }) }); w.port.gateways = async () => ({ gateways: [EVIL, GW], height: w.fed.height });
  w.pass = async (height) => { const out = []; for (const s of w.seats) { if (!s.down) out.push(...(await s.api.round({ height }))); await w.deliver(); } return out; };
  w.states = () => w.seats.map((s) => (s.api.stateOf(PROPOSAL) || {}).state || null); return w; };

above('its own epoch\'s seating is not held, the next is empty, the one after seats a gateway: held until then, paid through it, once', async () => {
  const w = seven((i, e) => (e === E0 + 1 ? [] : e === E0 + 2 ? SEATED : null)), at = readFrom(E0 + 2);
  for (const h of [START, START + 40, readFrom(E0 + 1), at - 1]) assert.ok((await w.pass(h)).every((x) => !x.ok), `held at ${h}`);
  assert.deepEqual([w.fed.submits.length, w.states().filter(Boolean)], [0, []], 'no plan, and never SHORT');
  await w.pass(at); assert.equal(w.seats[0].api.stateOf(PROPOSAL).plan.gatewayUrl, GW.url, 'the seated one, not the lowest key'); assert.deepEqual(new Set(w.states()), new Set([PAYOUT.PAID]));
  for (const h of [at + 2, at + 200, at + 900]) await w.pass(h); assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [1, 1]);
});
above('the epoch it starts in seats one: that is read from the first block on, whatever later epochs seat', async () => {
  const w = seven((i, e) => (e === E0 ? SEATED : [{ node: '6f'.repeat(32), url: EVIL.url, lightningPublicKey: EVIL.lightningPublicKey }])); await w.pass(START); assert.equal(w.seats[0].api.stateOf(PROPOSAL).plan.gatewayUrl, GW.url); assert.equal(w.fed.payments.length, 1);
});
above('only four seats hold the later seating yet: nothing goes out; once the others have it too it is paid, once', async () => {
  let late = 3; const e = E0 + 1, w = seven((i, x) => ((x === e || x === e + 1) && i >= late ? SEATED : null)), at = readFrom(e);
  for (let h = at; h < at + 14; h += 2) await w.pass(h); assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [0, 0]);
  // a plan that found too few signers may have run out by now: its gateway had its attempt in that epoch, and the next epoch seats it again
  late = 0; for (let h = at + 14; h < readFrom(e + 1) + 20 && !w.fed.payments.length; h += 2) await w.pass(h); await w.pass(readFrom(e + 1) + 40); assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [1, 1]);
});
above('every gateway of the epoch failed it: a later epoch that seats the same one again carries it (failure is judged per epoch)', async () => {
  const w = seven((i, e) => (e === E0 || e === E0 + 1 ? SEATED : null)); for (const i of [4, 5, 6]) w.seats[i].down = true;
  await w.pass(START); assert.equal(w.fed.submits.length, 0); assert.equal(w.seats[0].api.stateOf(PROPOSAL).state, PAYOUT.PLANNED); for (const i of [4, 5, 6]) w.seats[i].down = false;
  const from = readFrom(E0 + 1); for (let h = START + PLAN_EXPIRY_BLOCKS + 1; h < from; h += 7) { const out = await w.pass(h); if (w.fed.payments.length) break; void out; }
  assert.equal(w.fed.payments.length, 0, 'the one gateway of its epoch had its attempt'); for (let h = from; h < from + 2 * 7 && !w.fed.payments.length; h++) await w.pass(h);
  assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [1, 1]); assert.equal(w.seats[0].api.stateOf(PROPOSAL).plan.attempt, '1');
});
above('a gateway of an earlier epoch is on the list again: it is not taken for ever, the payout goes on to the next epoch', async () => {
  const at = (n, g) => [{ node: n.repeat(32), url: g.url, lightningPublicKey: g.lightningPublicKey }], C = { ...GW, url: 'https://c.example/', lightningPublicKey: '02' + 'cc'.repeat(32) };
  // E0 seats B alone, E0 + 1 A, E0 + 2 C; three seats are down, so no attempt finds five signers and each runs out
  const B = { ...GW, url: 'https://b.example/', lightningPublicKey: '02' + 'bb'.repeat(32) }, w = seven((i, e) => (e === E0 ? at('b1', B) : e === E0 + 1 ? at('a1', GW) : e === E0 + 2 ? at('c1', C) : null)); let listed = [GW, C];
  w.port.gateways = async () => ({ gateways: listed, height: w.fed.height }); for (const i of [4, 5, 6]) w.seats[i].down = true;
  const named = [], see = () => { for (const s of w.seats.slice(0, 4)) { const r = s.api.stateOf(PROPOSAL); if (r && r.plan) named[Number(r.plan.attempt || 0)] = r.plan.gatewayUrl; } };
  for (let h = readFrom(E0 + 1); h < readFrom(E0 + 2) && !named[0]; h++) { await w.pass(h); see(); } assert.equal(named[0], GW.url); listed = [B, GW, C];
  for (let h = readFrom(E0 + 1) + 1; h < readFrom(E0 + 2) + 90 && !named[1]; h++) { await w.pass(h); see(); } assert.equal(named[1], C.url, 'neither B of the epoch before nor A again'); assert.equal(w.fed.submits.length, 0);
});
above('the seatings a waiting payout reads are kept: from its first epoch on, until it is paid', async () => {
  let on = false; const w = seven((i, e) => (on && e === E0 ? SEATED : null)); await w.pass(START); assert.equal(w.seats[0].api.seatingFrom(), E0); on = true; await w.pass(START + 2); assert.equal(w.fed.payments.length, 1); assert.equal(w.seats[0].api.seatingFrom(), null);
  { const none = world({ more: () => ({ seatedGatewaysOf: () => null, guardians: () => new Map([['b1'.repeat(32), { members: [], signer: null, peers: [] }]]) }) }); await none.seats[0].api.round({ height: START }); assert.equal(none.seats[0].api.seatingFrom(), null, 'a seat that guards no federation keeps none for it'); }
  const keep = (from) => keepFrom({ seatingFrom: typeof from === 'function' ? from : () => from });
  assert.deepEqual([keep(null)(100), keep(99)(100), keep(40)(100), keep(1)(9000)], [94, 94, 40, 5300]);
  assert.deepEqual([keepFrom(null)(100), keepFrom({ seatingFrom: () => undefined }, null)(100)], [94, 94], 'a seat that pays no reserves keeps the six epochs');
  assert.deepEqual([keep(undefined)(9000), keep(() => { throw new Error('unread'); })(9000)], [5300, 5300], 'not known yet: nothing older is let go');
});
above('a seat restarts while a payout waits: its old seating is not deleted before the first pass can name the payout', async () => {
  const NOW = E0 + 9; let options = null;   // seven epochs past: more than the six kept for nothing
  const w = world({ create: (o) => { options ||= o; return createReservePayouts(o); }, more: () => ({ seatedGatewaysOf: () => null }) });
  for (const s of w.seats) await s.api.round({ height: readFrom(NOW) });
  const db = options.db; db.exec('CREATE TABLE IF NOT EXISTS gateway_seatings (federation TEXT NOT NULL, epoch INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (federation, epoch, kind))');
  db.prepare("INSERT INTO gateway_seatings VALUES (?, ?, 'standing', '{}')").run('b1'.repeat(32), E0);
  const S = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), sql = S.match(/DELETE FROM gateway_seatings WHERE epoch < \?/)[0];
  const gather = (api) => { db.prepare(sql).run(keepFrom(api)(NOW)); return db.prepare('SELECT COUNT(*) AS n FROM gateway_seatings WHERE epoch = ?').get(E0).n; };
  // after the start: no tip yet, so no payment is payable here, and the book's own rows still name the vote
  let tip = null, payable = [], wants = w.state.passed; const api = createReservePayouts({ ...options, heightNow: () => tip, passed: () => payable, waiting: () => wants });
  assert.equal(gather(api), 1, 'the gather 90 s after the start, before the first pass at 120 s');
  tip = readFrom(NOW); await api.round({ height: tip }); assert.equal(api.seatingFrom(), E0, 'held back by its census or a cap: it still waits'); assert.equal(gather(api), 1);
  payable = wants; await api.round({ height: tip }); assert.equal(gather(api), 1);
  wants = payable = []; assert.equal(api.seatingFrom(), null); assert.equal(gather(api), 0, 'nothing waits, known for sure: let go');
});
above('a guardian without its share for a moment, or whose census is unread, still keeps them', async () => {
  let feds = null; const w = world({ more: () => ({ seatedGatewaysOf: () => null, ...(feds ? { guardians: () => feds } : {}) }) }); feds = new Map([['b1'.repeat(32), { members: w.seats.map((s) => s.me), key: null, needed: 5, signer: null, peers: [] }]]);
  const v = world({ more: () => ({ seatedGatewaysOf: () => null, guardians: () => feds }) }), api = v.seats[0].api; await api.round({ height: START + 900 });
  assert.equal(api.seatingFrom(), E0, 'the reserve key is between two epochs'); feds = new Map(); assert.equal(api.seatingFrom(), undefined, 'the census is not read');
});
above('#6978: a seat that has not read its start epoch\'s gateways yet waits; it does not go on to a later epoch\'s', async () => {
  const LATER = [{ node: '6f'.repeat(32), url: EVIL.url, lightningPublicKey: EVIL.lightningPublicKey }]; let read = false;
  const w = seven((i, e) => (e === E0 ? (read ? SEATED : undefined) : e === E0 + 1 ? LATER : null)), at = readFrom(E0 + 1);
  assert.ok((await w.pass(at)).every((x) => !x.ok)); assert.deepEqual([w.fed.submits.length, w.states().filter(Boolean)], [0, []], 'no plan through the later one');
  read = true; await w.pass(at + 1); assert.equal(w.seats[0].api.stateOf(PROPOSAL).plan.gatewayUrl, GW.url); assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [1, 1]);
  const S = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8'), i = S.indexOf('    : (fid, epoch) => { const at = '), of = new Function('seatedGateways', 'gatewaySeatings', `return ${S.slice(i + 6, S.indexOf(';\n', i))};`);
  const f = of(new Map([['aa:7', { seated: SEATED }]]), new Map([['aa:7', {}], ['aa:5', {}]])); assert.deepEqual([f('AA', 7), f('aa', 5), f('aa', 4)], [SEATED, undefined, null]);
});
test('below the cut-over nothing changes: no seating is read, and none is kept for it', async () => {
  const w = seven(() => { throw new Error('read'); }); await w.pass(START); assert.equal(w.fed.payments.length, 1); assert.equal(w.seats[0].api.seatingFrom(), null);
});
