// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-page-client-1: ONE EXCHANGE SEAT REPLAYS ITS EARLIER ANSWER. The page's e-cash exchange (ecash-transfer.js) hands its
// notes of federation A to one seat and receives the seat's answer in federation B; the record is dropped as done on Success OR
// AlreadyReceived "crediting at least what was agreed" - and the 1.9 lock client's AlreadyReceived names no msat, so the credit is
// the answer string's FACE VALUE. A seat that answers the second exchange with the very string it answered the first one with is
// credited nothing (the wallet already holds those notes), yet the page books the exchange as done, drops the record (no evidence,
// never asked again) and the seat keeps the player's second 100 sat.
// SAFE: an exchange whose answer the wallet had already received before is not taken as paid (not ok, the record kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exchangeEcashInto, ECASH_EXCHANGE_PREFIX } from '../src/ecash-transfer.js';
import { encodeEcash, A, B } from './ecash-1149-rig.js';

const SEAT = 'https://seat-3.example';

test('wf1489-q91-page-client-1: a seat answering the second exchange with its first answer again is not booked as paid', async () => {
  const live = new Map();
  let salt = 0;
  const mint = (fed, msat) => { const e = encodeEcash(fed, msat, ++salt); live.set(e, { fed, msat: BigInt(msat) }); return e; };
  // the player's wallets as the 1.9 lock client answers: a second receive of a string is { state: 'AlreadyReceived' } with no msat
  const bal = { [A]: 200000n, [B]: 0n }, sent = new Map(), got = new Set();
  const wallet = (fed) => ({
    sendEcash: async (m, key) => { const msat = BigInt(m); if (bal[fed] < msat) throw new Error('insufficient balance'); bal[fed] -= msat; const ecash = mint(fed, msat); sent.set(key, { ecash, msat: String(msat) }); return JSON.stringify({ ecash, msat: Number(msat) }); },
    sentEcash: async (key) => JSON.stringify(sent.get(key) || null),
    receiveEcash: async (e) => {
      if (got.has(e)) return JSON.stringify({ state: 'AlreadyReceived' });
      const n = live.get(e); if (!n) return JSON.stringify({ state: 'Rejected' }); if (n.fed !== fed) throw new Error('WrongFederation');
      live.delete(e); got.add(e); bal[fed] += n.msat; return JSON.stringify({ state: 'Success' });
    },
  });
  const wallets = { [A]: wallet(A), [B]: wallet(B) };
  // THE HOSTILE SEAT: takes every note handed to it; answers its first B string, and that same string to every later exchange
  let seatTook = 0n, firstAnswer = null;
  const fetcher = async (url, o = {}) => {
    if (!o.method || o.method === 'GET') return { ok: true, status: 200, json: async () => ({ maxMsat: '1000000', holds: { [B]: '500000' } }) };
    const body = JSON.parse(o.body);
    const n = live.get(body.ecash); if (n) { live.delete(body.ecash); seatTook += n.msat; }
    if (!firstAnswer) firstAnswer = mint(B, BigInt(body.amountMsat));
    return { ok: true, status: 200, json: async () => ({ ecash: firstAnswer, msat: body.amountMsat }) };
  };
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const T0 = 1_800_000_000_000;
  const first = await exchangeEcashInto({ storage, from: A, to: B, needMsat: 100000n, seats: [SEAT], walletFrom: wallets[A], walletTo: async () => wallets[B], fetcher, nowMs: T0 });
  const second = await exchangeEcashInto({ storage, from: A, to: B, needMsat: 100000n, seats: [SEAT], walletFrom: wallets[A], walletTo: async () => wallets[B], fetcher, nowMs: T0 + 1000 });
  const kept = [...store.keys()].filter((k) => k.startsWith(ECASH_EXCHANGE_PREFIX)).map((k) => JSON.parse(store.get(k)).state);
  const facts = { first: { ok: first.ok, msat: first.msat }, second: { ok: second.ok, state: second.state, msat: second.msat }, seatTookMsat: String(seatTook),
    playerA: String(bal[A]), playerB: String(bal[B]), recordsKept: kept };
  console.log('  FACTS q91-page-client-1:', JSON.stringify(facts));
  assert.equal(first.ok, true, 'the first exchange is honest');
  assert.equal(bal[B], 100000n, 'the player holds 100 sat of B for 200 sat of A handed over');
  assert.equal(second.ok, false, `the second exchange was credited nothing (its answer was the first one's string again) yet it is booked as paid and its record dropped: ${JSON.stringify(facts)}`);
});
