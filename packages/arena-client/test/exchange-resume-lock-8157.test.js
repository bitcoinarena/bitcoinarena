// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8157: another phrase's lock is held as long as its take-back runs, and the short wait is the resume's alone
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../src/ecash-transfer.js';
import { openPlayerWallet, forgetPhraseWallets } from '../src/page-lock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { encodeEcash } from './ecash-1149-rig.js';
const FED = Buffer.from(TEST_FEDERATION_ID).toString('hex'), B = '4d'.repeat(32), P = '31'.repeat(32), P16 = P.slice(0, 16);
const INVITE = 'fed11qgqzc2nhwden5te0vejkg6tdd9h8gepwvejkg6tdd9h8garhduhx6at5d9h8jmn9wshxxmmd9uqqzgxg6s3evnr6m9zdxr6hxkdkukexpcs3mn7mj3g5pc5dfh63l4tj6g9zk4er';
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
const success = (T, e) => JSON.stringify({ state: 'Success', msat: String(T.ecashFaceValue(e).msat) });
function reclaiming(T, S, n, salt) {
  const key = `${T.ECASH_EXCHANGE_PREFIX}${n}.0`; let r = T.moveEcashTransfer(S, key, null, 'intent', { from: FED, to: B, msat: '100000', seat: 'http://s1', fromKey: P16 });
  r = T.moveEcashTransfer(S, key, r, 'kept', { ecash: encodeEcash(FED, 100_000n, salt), msat: '100000' });
  r = T.moveEcashTransfer(S, key, r, 'handed', { seat: 'http://s1', handedAtMs: 1 }); T.moveEcashTransfer(S, key, r, 'reclaiming', { refusedBySeat: true }); return key;
}
const lockList = () => { const L = { held: false, request: async (n, o, fn) => { L.held = true; try { return await fn({}); } finally { L.held = false; } } }; return L; };
const until = (p, ms) => Promise.race([p, sleep(ms).then(() => 'still running')]);

test(`C1: healthy federation, slow cold open of ANOTHER phrase's wallet (longer than the wait, under openMs): the receive starts only under that phrase's lock`, async () => {
  const S = store(), locks = lockList(), at = [], key = reclaiming(T, S, 1, 1); let forgotten = 0;
  await T.resumeEcashExchanges({ storage: S, keys: [key], phrase16: 'ee'.repeat(8), locks, openMs: 1000, reclaimWaitMs: 100, walletFor: async () => { throw new Error('not this phrase'); },
    walletForPhrase: async () => { await sleep(300); return { receiveEcash: async (e) => { at.push({ held: locks.held, forgotten }); return success(T, e); } }; }, leavePhrase: () => { forgotten++; } });
  await sleep(500);
  console.log(`# C1 receive began with ${JSON.stringify(at)}`);
  assert.deepEqual(at, [{ held: true, forgotten: 0 }]);
  // settled: the mark and the wallets are dropped, then the lock goes
  assert.deepEqual([locks.held, forgotten, S.getItem('arena.seed.collecting.' + P16)], [false, 1, null]);
});
test(`C2: a take-back of ANOTHER phrase in flight: no second client is opened on that phrase's store beside it`, async () => {
  const S = store(), locks = lockList(), key = reclaiming(T, S, 2, 2); let joins = 0, running = 0; const free = [];
  const LockClient = { join: async () => { joins++; return { balanceMsat: async () => '0', receiveEcash: (e) => { running++; return new Promise((ok) => free.push(() => { running--; ok(success(T, e)); })); } }; } };
  const open = () => openPlayerWallet({ federationId: TEST_FEDERATION_ID, invite: INVITE, seed: new Uint8Array(32).fill(0x31), LockClient, storage: S });
  const pass = T.resumeEcashExchanges({ storage: S, keys: [key], phrase16: 'ee'.repeat(8), locks, openMs: 1000, reclaimWaitMs: 100, walletFor: open, walletForPhrase: open, leavePhrase: () => forgetPhraseWallets(P16) });
  const rows = await until(pass, 700);
  const during = { lockHeld: locks.held, running }, marked = !!S.getItem('arena.seed.collecting.' + P16);
  if (!locks.held) await open();   // what the page's combine, or another tab, does once the lock is free
  console.log(`# C2 ${JSON.stringify({ ...during, joins })}`);
  for (const f of free) f(); await sleep(200);   // released before any assert: a red one leaves no beat running
  assert.notEqual(rows, 'still running', 'the pass goes on while the take-back runs');
  assert.deepEqual(rows.map((r) => r.waiting), [true]);
  assert.ok(marked, 'the collecting mark stays with the lock');
  assert.equal(during.running, 1); assert.equal(joins, 1, 'a second client on one store');
  assert.deepEqual([locks.held, S.getItem('arena.seed.collecting.' + P16)], [false, null]);
});
test(`C3: a refused hand-over whose healthy take-back needs 9 s: the next offering seat is asked`, async () => {
  const S = store(), posts = []; let n = 60;
  const from = { sendEcash: async (m) => JSON.stringify({ ecash: encodeEcash(FED, BigInt(m), n++), msat: m }), receiveEcash: async (e) => { await sleep(9000); return success(T, e); } };
  const fetcher = async (u, o) => { if (!o || o.method !== 'POST') return new Response(JSON.stringify({ holds: { [B]: '900000' }, maxMsat: '900000' })); posts.push(u.slice(7, 9));
    return u.startsWith('http://s1') ? new Response('no', { status: 409 }) : new Response(JSON.stringify({ ecash: encodeEcash(B, 100_000n, 90), msat: '100000' })); };
  const r = await T.exchangeEcashInto({ storage: S, from: FED, to: B, needMsat: '100000', seats: ['http://s1', 'http://s2'], walletFrom: from, walletTo: async () => ({ receiveEcash: async (e) => success(T, e) }), fetcher });
  console.log(`# C3 ${JSON.stringify({ ok: r.ok, pending: r.pending, why: r.why, posts })}`);
  assert.equal(r.ok, true);
});
test('Q3: a later pass does not wait again for take-backs already in flight', async () => {
  const S = store(), keys = [5, 6, 7].map((i) => reclaiming(T, S, i, 100 + i));
  const go = () => T.resumeEcashExchanges({ storage: S, keys, phrase16: P16, locks: null, reclaimWaitMs: 1000, walletFor: async () => ({ receiveEcash: () => new Promise(() => {}) }) });
  await go(); const t = Date.now(); const rows = await go(); const ms = Date.now() - t;
  console.log(`# Q3 second pass ${ms} ms`);
  assert.deepEqual(rows.map((r) => r.waiting), [true, true, true]);
  assert.ok(ms < 1000, `the second pass waited ${ms} ms`);
});
// All records of one other phrase are handled under ONE hold of its lock
const ME = 'ee'.repeat(8);
const nameList = () => { const held = new Set(); return { held, request: async (n, o, fn) => { if (held.has(n)) return fn(null); held.add(n); try { return await fn({ name: n }); } finally { held.delete(n); } } }; };   // as the browser's: ifAvailable gives null while the name is held
const handed = (T, S, n, salt) => {
  const key = `${T.ECASH_EXCHANGE_PREFIX}${n}.0`; let r = T.moveEcashTransfer(S, key, null, 'intent', { from: FED, to: B, msat: '100000', seat: 'http://s1', fromKey: P16 });
  r = T.moveEcashTransfer(S, key, r, 'kept', { ecash: encodeEcash(FED, 100_000n, salt), msat: '100000' });
  T.moveEcashTransfer(S, key, r, 'handed', { seat: 'http://s1', handedAtMs: Date.now() }); return key;
};
const seatAnswers = (salt) => async () => new Response(JSON.stringify({ ecash: encodeEcash(B, 100_000n, salt), msat: '100000' }));
const state = (S, k) => (T.readEcashTransfer(S, k) || { state: 'done' }).state;
const noOwn = async () => { throw new Error('not this phrase'); };
test('F1a: another phrase, first take-back halted: its second exchange (the seat answers, healthy federation) is finished in this page', async () => {
  const S = store(), locks = nameList(), k1 = reclaiming(T, S, 11, 11), k2 = handed(T, S, 12, 12); let free = () => {};
  const go = () => T.resumeEcashExchanges({ storage: S, keys: [k1, k2], phrase16: ME, locks, openMs: 1000, reclaimWaitMs: 100, fetcher: seatAnswers(50), walletFor: noOwn,
    walletForPhrase: async (h, f) => ({ receiveEcash: (e) => (f === FED ? new Promise((r) => { free = () => r(success(T, e)); }) : Promise.resolve(success(T, e))) }) });
  const p1 = await until(go(), 800), p2 = await until(go(), 800);
  const left = state(S, k2); free(); await sleep(100);   // released before any assert
  console.log(`# F1a second record ${left}; lock after the settle ${locks.held.size}`);
  assert.notEqual(p1, 'still running'); assert.notEqual(p2, 'still running');
  assert.equal(left, 'done');
  assert.deepEqual([locks.held.size, S.getItem('arena.seed.collecting.' + P16)], [0, null]);
});
test('F1b: another phrase, first take-back only slow (longer than the short wait): both exchanges finished by one pass', async () => {
  const S = store(), locks = nameList(), k1 = reclaiming(T, S, 13, 13), k2 = handed(T, S, 14, 14);
  await until(T.resumeEcashExchanges({ storage: S, keys: [k1, k2], phrase16: ME, locks, openMs: 1000, reclaimWaitMs: 100, fetcher: seatAnswers(51), walletFor: noOwn,
    walletForPhrase: async () => ({ receiveEcash: async (e) => { await sleep(300); return success(T, e); } }) }), 1500);
  await sleep(600); const l = [k1, k2].map((k) => state(S, k));
  console.log(`# F1b ${l}`); assert.deepEqual(l, ['done', 'done']);
  assert.deepEqual([locks.held.size, S.getItem('arena.seed.collecting.' + P16)], [0, null]);
});
test('F1c: two records of one other phrase, both take-backs slow: the lock, the mark and the wallets go once, after both', async () => {
  const S = store(), locks = nameList(), keys = [reclaiming(T, S, 15, 15), reclaiming(T, S, 16, 16)], free = []; let holds = 0, forgotten = 0;
  const go = () => T.resumeEcashExchanges({ storage: S, keys, phrase16: ME, locks, openMs: 1000, reclaimWaitMs: 100, walletFor: noOwn, onHold: () => { holds++; }, leavePhrase: () => { forgotten++; },
    walletForPhrase: async () => ({ receiveEcash: (e) => new Promise((ok) => free.push(() => ok(success(T, e)))) }) });
  const now = () => [locks.held.size, !!S.getItem('arena.seed.collecting.' + P16), forgotten];
  const first = await until(go(), 800), later = await until(go(), 800);   // a later pass in the same page uses the same hold
  const both = now(), receives = free.length;
  if (free[0]) free[0](); await sleep(100); const one = now();
  for (const f of free.slice(1)) f(); await sleep(100); const none = now();
  console.log(`# F1c ${JSON.stringify({ receives, both, one, none, holds })}`);
  assert.notEqual(first, 'still running'); assert.notEqual(later, 'still running');
  assert.deepEqual([first, later].map((rows) => rows.map((r) => r.waiting)), [[true, true], [true, true]]);
  assert.equal(receives, 2, 'one receive per record');
  assert.deepEqual([both, one, none], [[1, true, 0], [1, true, 0], [0, false, 1]]);
  assert.equal(holds, 1, 'said once per hold');
});
