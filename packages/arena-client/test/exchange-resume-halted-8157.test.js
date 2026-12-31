// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// State audit 2026-12-30, area federation, finding 1. The seat's side is the real createEcashExchange, the page's side the real
// resumeEcashExchanges. The one stand-in for the halt: the lock client's receiveEcash never answers in a HALTED federation
// (as liquidation-claim.js says, kanban #2196).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as T from '../src/ecash-transfer.js';
import { createEcashExchange } from '../../arena-node/src/ecash-exchange.js';
import { encodeEcash } from './ecash-1149-rig.js';

const H = '11'.repeat(32), A = '33'.repeat(32), B = '4d'.repeat(32), PHRASE = 'ab'.repeat(8);

async function run({ halted }) {
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const got = { [H]: 0n, [A]: 0n, [B]: 0n }, asked = [];
  const ports = Object.fromEntries([H, A, B].map((f) => [f, { ecashBalance: async () => 500_000n,
    ecashReceive: async (e) => { const m = T.ecashFaceValue(e).msat; return { state: 'Success', msat: m, carriedMsat: m }; },
    ecashSend: async (m) => ({ ecash: encodeEcash(f, m, 9), msat: m }), ecashSent: async () => ({ found: false }) }]));
  const seat = createEcashExchange({ db: new DatabaseSync(':memory:'), trusted: () => true, portOf: async (f) => ports[f], halted: (f) => (f === H ? { height: 100 } : null) });
  const fetcher = async (u, o) => {
    const r = await seat.exchange(JSON.parse(o.body)); asked.push(r.ok ? 200 : r.status);
    return { ok: r.ok, status: r.ok ? 200 : r.status, json: async () => r, text: async () => r.why || '' };
  };
  const wallet = (f) => ({ receiveEcash: (e) => (f === H && halted ? new Promise(() => {})
    : (got[f] += T.ecashFaceValue(e).msat, Promise.resolve(JSON.stringify({ state: 'Success', msat: String(T.ecashFaceValue(e).msat) })))) });
  const keep = (n, from, salt) => { const ecash = encodeEcash(from, 100_000n, salt), key = `${T.ECASH_EXCHANGE_PREFIX}${n}.0`, atMs = Date.now();
    let rec = T.moveEcashTransfer(storage, key, null, 'intent', { kind: 'exchange', from, to: B, msat: '100000', seat: 'http://s1', fromKey: PHRASE, atMs });
    rec = T.moveEcashTransfer(storage, key, rec, 'kept', { ecash, msat: '100000' });
    T.moveEcashTransfer(storage, key, rec, 'handed', { seat: 'http://s1', handedAtMs: atMs }); return key; };
  const keys = [keep(1, H, 1), keep(2, A, 2)];   // two exchanges left behind by a closed tab: one out of H, one between two healthy ones
  let timer;
  const said = await Promise.race([
    T.resumeEcashExchanges({ storage, keys, seats: [], fetcher, phrase16: PHRASE, locks: null, timeoutMs: 1000, openMs: 1000, reclaimWaitMs: 200, walletFor: async (f) => wallet(f) }),
    new Promise((ok) => { timer = setTimeout(() => ok('never answered'), 10_000); })]);
  clearTimeout(timer);
  return { said, got, asked, states: keys.map((k) => (T.readEcashTransfer(storage, k) || { state: 'gone' }).state) };
}

test('control: the federation answers the take-back - both exchanges are finished', async () => {
  const r = await run({ halted: false });
  assert.deepEqual(r.asked, [409, 200]);
  assert.deepEqual(r.states, ['gone', 'gone']);
  assert.equal(r.got[B], 100_000n);
});

test('a kept exchange out of a HALTED federation does not hold up the healthy one behind it, nor the join that waits', async () => {
  const r = await run({ halted: true });
  console.log(`# asked ${r.asked} states ${r.states} received in B ${r.got[B]}`);
  assert.notEqual(r.said, 'never answered', 'the resume (awaited by every join that needs an exchange) never ended');
  assert.equal(r.got[B], 100_000n, 'the exchange between the healthy federations was finished');
});

// THE EDGE CASES. One world per test; the salts differ, because the take-backs in flight are kept by e-cash string in the module.
function world() {
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const asked = [], got = { B: 0n }, calls = [];
  const ports = Object.fromEntries([H, A, B].map((f) => [f, { ecashBalance: async () => 500_000n,
    ecashReceive: async (e) => { const m = T.ecashFaceValue(e).msat; return { state: 'Success', msat: m, carriedMsat: m }; },
    ecashSend: async (m) => ({ ecash: encodeEcash(f, m, 9), msat: m }), ecashSent: async () => ({ found: false }) }]));
  const seat = createEcashExchange({ db: new DatabaseSync(':memory:'), trusted: () => true, portOf: async (f) => ports[f], halted: (f) => (f === H ? { height: 100 } : null) });
  const fetcher = async (u, o) => {
    const r = await seat.exchange(JSON.parse(o.body)); asked.push(r.ok ? 200 : r.status);
    return { ok: r.ok, status: r.ok ? 200 : r.status, json: async () => r, text: async () => r.why || '' };
  };
  // the wallet of H answers only when the test says so (calls[i].ok / .no)
  const walletFor = async (f) => ({ receiveEcash: (e) => (f === H ? new Promise((ok, no) => calls.push({ e, ok, no }))
    : (f === B && (got.B += T.ecashFaceValue(e).msat), Promise.resolve(JSON.stringify({ state: 'Success', msat: String(T.ecashFaceValue(e).msat) })))) });
  const keep = (n, from, salt) => { const ecash = encodeEcash(from, 100_000n, salt), key = `${T.ECASH_EXCHANGE_PREFIX}${n}.0`, atMs = Date.now();
    let rec = T.moveEcashTransfer(storage, key, null, 'intent', { kind: 'exchange', from, to: B, msat: '100000', seat: 'http://s1', fromKey: PHRASE, atMs });
    rec = T.moveEcashTransfer(storage, key, rec, 'kept', { ecash, msat: '100000' });
    T.moveEcashTransfer(storage, key, rec, 'handed', { seat: 'http://s1', handedAtMs: atMs }); return key; };
  const resume = async (keys) => {
    let timer;
    const said = await Promise.race([
      T.resumeEcashExchanges({ storage, keys, seats: [], fetcher, phrase16: PHRASE, locks: null, timeoutMs: 1000, openMs: 1000, reclaimWaitMs: 200, walletFor }),
      new Promise((ok) => { timer = setTimeout(() => ok('never answered'), 10_000); })]);
    clearTimeout(timer);
    assert.notEqual(said, 'never answered', 'the resume never ended');
    return said;
  };
  const read = (k) => T.readEcashTransfer(storage, k);
  return { storage, asked, got, calls, keep, resume, read };
}
const settled = () => new Promise((ok) => setImmediate(ok));
const answer = (state, msat) => JSON.stringify({ state, ...(msat ? { msat } : {}) });

test('two exchanges out of the halted federation: each waits for its own take-back, the third is finished, no second receive', async () => {
  const w = world();
  const keys = [w.keep(1, H, 11), w.keep(2, H, 12), w.keep(3, A, 13)];
  const first = await w.resume(keys);
  assert.deepEqual(first.map((r) => [r.ok, !!r.waiting]), [[false, true], [false, true], [true, false]]);
  assert.equal(w.got.B, 100_000n);
  assert.equal(w.calls.length, 2);
  assert.notEqual(w.calls[0].e, w.calls[1].e);
  for (const i of [0, 1]) assert.deepEqual([w.read(keys[i]).state, w.read(keys[i]).ecash], ['reclaiming', w.calls[i].e], 'the wait moved nothing');
  assert.equal(w.read(keys[2]), null);
  // the claim on each record is aged past its 5 minutes: the receive in flight in this page still is the only one
  for (const k of keys.slice(0, 2)) { const rec = w.read(k); w.storage.setItem(k, JSON.stringify({ ...rec, receivingAtMs: rec.receivingAtMs - T.ECASH_RECEIVE_CLAIM_MS - 60_000 })); }
  const second = await w.resume(keys);
  assert.deepEqual(second.map((r) => [r.pending, r.waiting]), [[true, true], [true, true]]);
  assert.equal(w.calls.length, 2, 'no second receive while one is in flight');
});

test('the federation comes back while the page is open: the take-back behind ends the record; one that failed is asked again', async () => {
  const w = world();
  const keys = [w.keep(1, H, 21), w.keep(2, A, 22)];
  await w.resume(keys);
  w.calls[0].no(new Error('not yet')); await settled();   // behind: fails late, as a receive that throws does
  assert.deepEqual([w.read(keys[0]).state, w.read(keys[0]).receivingAtMs], ['reclaiming', undefined], 'the claim is given back');
  const again = await w.resume(keys);
  assert.deepEqual(again.map((r) => r.waiting), [true]);
  assert.equal(w.calls.length, 2, 'the ended take-back is not kept: a new receive');
  w.calls[1].ok(answer('Success', '100000')); await settled();
  assert.equal(w.read(keys[0]), null, 'taken back behind: the record is gone, as after a take-back in time');
  assert.deepEqual(await w.resume(keys), []);
  assert.equal(w.calls.length, 2);
});

test('the take-back answers Rejected late: the record goes back to asking the seat, as a take-back in time does', async () => {
  const w = world();
  const keys = [w.keep(1, H, 31)];
  await w.resume(keys);
  w.calls[0].ok(answer('Rejected')); await settled();
  const rec = w.read(keys[0]);
  assert.deepEqual([rec.state, rec.seatTook, rec.ecash, rec.receivingAtMs], ['handed', true, w.calls[0].e, undefined]);
  const again = await w.resume(keys);
  assert.deepEqual(again.map((r) => [r.ok, r.pending, !!r.waiting]), [[false, true, false]]);
  assert.deepEqual(w.asked, [409, 409], 'the seat is asked again');
  assert.equal(w.calls.length, 1, 'a seat known to hold the notes is not taken back from twice');
  assert.equal(w.read(keys[0]).state, 'handed');
});
