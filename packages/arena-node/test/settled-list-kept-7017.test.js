// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7017: THE SEAT ANSWERS THE LIST OF SETTLED ROUNDS FROM WHAT IT KEEPS - on the disk, over a restart; what is not there is built once, one round at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unwritten } from './settlement-writers.js';
import { LockSettlement, SUMMARY_BUILD_MS } from '../src/settlement.js';
import * as curve from '../src/curve.js';
import { joinedWithLock } from './lock-fixture.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';

const TX = 'aa'.repeat(32), ridOf = (i) => { const r = new Uint8Array(32); r[0] = 0x5e; r[31] = i; return r; }, hex = (u) => Buffer.from(u).toString('hex');
/** A seat over `disk` (round -> summary kept with the landed txid): how often each round was built, how many builds ran at once, and in which order. */
function seat(disk = new Map(), { state = 'ACCEPTED', build = null, moves = {} } = {}) {
  const S = { built: [], now: 0, most: 0, disk };
  const round = { ...unwritten, get: () => null, lockSettlement: () => ({ state, txid: moves.txid || TX }), lockSettlementMoves: () => ({ txid: TX, claims: [`${'bb'.repeat(32)}:0`], payouts: 1, ...moves }),
    settlementSummary: (rid, txid) => (txid === TX ? disk.get(hex(rid)) || null : null), putSettlementSummary: ({ roundId, txid, summary }) => { assert.equal(txid, TX); if (!disk.has(hex(roundId))) disk.set(hex(roundId), JSON.parse(JSON.stringify(summary))); } };
  const s = new LockSettlement(round, { curve, random: () => new Uint8Array(32), dkg: {}, port: { settle: async () => ({}) } });
  s.planOf = async (rid) => { S.built.push(rid[31]); S.now++; S.most = Math.max(S.most, S.now); await (build ? build(rid) : new Promise((r) => setTimeout(r, 2))); S.now--;
    return { ok: true, plan: { claims: [{ kind: 'stake', amountMsat: 1000n, outpoint: { txid: new Uint8Array(32).fill(0xbb), outIdx: 0n } }], payouts: [{ kind: 'qualifier', payoutPk: new Uint8Array(33).fill(2), msat: 900n, feeMsat: 0n }], poolMsat: 1000n, inputFeesMsat: 0n, paidMsat: 900n } }; };
  return Object.assign(S, { s, ask: (i, o) => s.summaryOf(ridOf(i), o), list: async (n) => { const out = []; for (let i = 0; i < n; i++) out.push(await s.summaryOf(ridOf(i), { later: true })); return out; } });
}
const LIST = 12;

test('a second ask builds nothing, nor does one after a restart, and all three say the same', async () => {
  const a = seat(), first = await a.list(LIST); assert.equal(a.built.length, LIST); assert.ok(first.every((x) => x.payouts[0].msat === '900'));
  assert.deepEqual(await a.list(LIST), first); assert.equal(a.built.length, LIST);
  const b = seat(a.disk); assert.deepEqual(JSON.parse(JSON.stringify(await b.list(LIST))), JSON.parse(JSON.stringify(first))); assert.equal(b.built.length, 0);
});
test('two asks at once build each round once, and never two rounds at a time', async () => {
  const a = seat(), [x, y, z] = await Promise.all([a.list(LIST), a.list(LIST), Promise.all(Array.from({ length: LIST }, (_, i) => a.ask(i)))]); assert.deepEqual(x, y); assert.deepEqual(x, z);
  assert.equal(a.built.length, LIST); assert.equal(a.most, 1);
});
test('a round somebody asks for by itself goes before a list\'s, also one the list waits for', async () => {
  let open; const gate = new Promise((ok) => { open = ok; }), a = seat(new Map(), { build: async (rid) => { if (rid[31] === 0) await gate; } });
  const all = [0, 1, 2, 3].map((i) => a.ask(i, { later: true }));
  while (!a.built.length) await new Promise((r) => setImmediate(r));   // the list's first build is under way; asks of one tick are ordered before any begins
  const one = a.ask(9), two = a.ask(3); open(); await Promise.all([...all, one, two]);
  assert.deepEqual(a.built, [0, 9, 3, 1, 2]);
});
test('a signed answer stands over a rebuilt one, whichever came first', async () => {
  const round = Object.create(Round.prototype); round.db = openStore(':memory:'); const rid = ridOf(1), read = () => round.settlementSummary(rid, TX).payouts[0].msat;
  const put = (msat, signed) => round.putSettlementSummary({ roundId: rid, txid: TX, summary: { txid: TX, payouts: [{ msat }] }, signed });
  put('rebuilt', false); put('signed', true); assert.equal(read(), 'signed'); put('again rebuilt', false); assert.equal(read(), 'signed');
});
test('one built for another transaction than the moves name is not answered', async () => {
  const moves = {}, a = seat(new Map(), { state: 'SUBMITTING', moves }); assert.ok(await a.ask(1)); moves.txid = 'cc'.repeat(32); await a.ask(1); assert.equal(a.built.length, 2);
});
test('the loop runs between two builds', async () => { const a = seat(new Map(), { build: async () => {} }); let turns = 0, on = true; (function t() { if (on) { turns++; setImmediate(t); } })(); await a.list(LIST); on = false; assert.ok(turns >= LIST, `${turns}`); });
test('a build that never ends holds up nobody for good', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); let n = 0; const a = seat(new Map(), { build: (rid) => (rid[31] === 1 && n++ === 0 ? new Promise(() => {}) : Promise.resolve()) });
  a.ask(1); const next = a.ask(2); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); t.mock.timers.tick(SUMMARY_BUILD_MS); assert.ok(await next);
  assert.equal(await a.ask(1), null, 'it is remembered as failed'); assert.equal(a.built.filter((i) => i === 1).length, 1, 'and not built again at once');
});
test('what is on the disk counts only for the landed transaction and as many payouts; a round not settled yet is built, and not kept on the disk', async () => {
  const other = new Map([[hex(ridOf(1)), { txid: TX, payouts: [{}, {}] }]]), a = seat(other); assert.equal((await a.ask(1)).payouts.length, 1); assert.equal(a.built.length, 1);
  const open = seat(new Map(), { state: 'SUBMITTING' }); assert.ok(await open.ask(1)); assert.equal(open.disk.size, 0);
});
test('the door: a day\'s list sixty times a minute, a week\'s thirty, then a refusal that is not an empty list', async () => {
  const s = await joinedWithLock(); try {
    const at = (days) => fetch(`http://127.0.0.1:${s.d.port}/settled?since=${Date.now() - days * 86_400_000}`), codes = [];
    for (let i = 0; i < 31; i++) codes.push((await at(7)).status); assert.deepEqual(codes, [...Array(30).fill(200), 429]);
    const day = await at(1); assert.equal(day.status, 200); const j = await day.json(); assert.ok(Array.isArray(j.rounds) && /^[0-9a-f]{128}$/.test(j.sig));
    const no = await at(7); assert.equal(no.headers.get('retry-after'), '60'); assert.equal(no.headers.get('access-control-allow-origin'), '*');
    assert.ok(no.headers.get('access-control-expose-headers').split(', ').includes('retry-after')); const said = await no.json(); assert.deepEqual(said, { refused: 'rate', retryAfterS: 60 }); assert.equal(said.rounds, undefined);
  } finally { await s.d.close(); }
});
