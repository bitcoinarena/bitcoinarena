// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound, standing } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { cancelId, sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { bookSettlement } from '../../arena-protocol/src/book-ledger.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-locks', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const STAKE = 10_000n;                          // 10 sat an order: a 9,900 msat stake lock and a 100 msat fee lock
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const RTT_MS = [56, 54, 57, 53, 55, 58, 52, 56, 60, 54, 55, 57, 53, 56, 59, 61, 55, 54, 66, 57, 53, 56, 58, 55, 67, 54, 52, 57, 56, 106, 55, 54, 58, 56, 62, 53, 57, 55, 54, 60];
const B = 500;
const [A0, A1] = UPDOWN.attestors;
const player = (n) => ({ ...LOSER, name: `o${n}`, key: b32(0x60 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });
const sum = (xs) => xs.reduce((t, x) => t + x, 0n);
const pct = (xs, q) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

test('#6087: an order whose locks 1 or 3 of 7 seats hold gets its stake back', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: STAKE, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid), base = (d) => `http://127.0.0.1:${d.port}`;
  const doors = (e, lock = '') => Promise.all(w.nodes.map((d) => fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`).then(async (r) => (r.status === 200 ? '200' : `${r.status} ${(await r.text()).trim().slice(0, 90)}`))));
  const locks = (e) => Promise.all(w.nodes.map((d) => fetch(`${base(d)}/order-locks?entry=${toHex(e.eid)}`).then((r) => (r.status === 200 ? r.json() : null))));
  const full = (l) => l.filter((x) => x && x.stake && x.fee).length, ok = (l) => l.filter((x) => x === '200').length;
  const order = (n, only) => lockAndPlay(w, player(n), { noMarks: true, pick: YES, order: cents(40), only });
  try {
    const A = await order(2, [0]), B3 = await order(3, [0, 1, 2]), C = await order(6, [0]);   // C is cancelled below
    await order(4, undefined); await lockAndPlay(w, player(5), { noMarks: true, pick: NO, order: cents(20) });
    await wait(6000);
    const before = { A: full(await locks(A)), B: full(await locks(B3)), C: full(await locks(C)) };
    const cancelled = await fetch(`${base(w.nodes[0])}/cancel?entry=${toHex(C.eid)}`, { method: 'POST', body: ed25519.sign(cancelId({ roundId: w.rid, entryId: C.eid }), C.session) }).then((r) => r.status);
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    skipTo(Number(o.finalAtMs) + 100);
    const split = { A: await doors(A), B: await doors(B3), Bfee: await doors(B3, '&lock=fee') };
    const atClose = { A: full(await locks(A)), B: full(await locks(B3)), C: full(await locks(C)) };
    const batched = (await Promise.all(w.nodes.flatMap((d) => ['book', 'book-certificates'].map((p) => fetch(`${base(d)}/${p}?round=${rid}`).then((r) => r.text()))))).join(' ');
    // the seats hand the locks on 30 s after the close (entry-relay.js ORDER_LOCK_AFTER_MS)
    await wait(40_000);
    const held = { A: full(await locks(A)), B: full(await locks(B3)), C: full(await locks(C)) };
    const sign = { A: ok(await doors(A)), Afee: ok(await doors(A, '&lock=fee')), B: ok(await doors(B3)), Bfee: ok(await doors(B3, '&lock=fee')), C: ok(await doors(C)), Cfee: ok(await doors(C, '&lock=fee')) };
    console.log('MEASURED', JSON.stringify({ before, cancelled, atClose, signA: ok(split.A), signB: ok(split.B), signBfee: ok(split.Bfee), whyB: [...new Set(split.B)], held, sign, book: batched.slice(0, 200), bookLen: batched.length }));
    assert.deepEqual(before, { A: 1, B: 3, C: 1 }, 'no lock of an order leaves a seat before the close');
    assert.equal(cancelled, 202, 'C is cancelled before the close');
    for (const e of [A, B3, C]) assert.ok(!batched.includes(toHex(e.eid)), 'neither order is in a batch');
    assert.ok(held.A >= 5 && held.B >= 5 && held.C >= 5, `after the close the seats hand an order's locks on: ${JSON.stringify(held)}`);
    for (const k of ['A', 'Afee', 'B', 'Bfee', 'C', 'Cfee']) assert.ok(sign[k] >= 5, `five doors sign ${k} back: ${JSON.stringify(sign)}`);
  } finally { await w.close(); }
});

// THE RETURN ASKED BETWEEN THE TWO LOCKS OF A HAND-ON (kanban #6087): a seat that signed a stake's return takes its fee lock no more, so the fee
// must reach a seat first. Each time the hand-on has given a seat a stake lock, that seat's forfeit door is asked for the stake at once.
test('#6087: a stake asked back the moment a seat is handed it does not strand the fee', { timeout: 110000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: STAKE, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid), base = (d) => `http://127.0.0.1:${d.port}`;
  const doors = (e, lock = '') => Promise.all(w.nodes.map((d) => fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`).then(async (r) => { await r.text(); return r.status; })));
  const ok = (l) => l.filter((x) => x === 200).length;
  const real = globalThis.fetch;
  let A, askedBetween = 0;
  try {
    A = await lockAndPlay(w, player(2), { noMarks: true, pick: YES, order: cents(40), only: [0] });
    await lockAndPlay(w, player(4), { noMarks: true, pick: YES, order: cents(40) });
    await wait(6000);
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    globalThis.fetch = async (url, init) => {
      const r = await real(url, init);
      const u = new URL(url);
      if (init?.method === 'POST' && u.pathname === '/lock' && u.searchParams.get('entry') === toHex(A.eid) && r.status === 201) {
        await real(`${u.origin}/forfeit?round=${rid}&entry=${toHex(A.eid)}`).then((x) => x.text());
        askedBetween++;
      }
      return r;
    };
    skipTo(Number(o.finalAtMs) + 100);
    // the seats hand on 30 s after the close, spread over 60 s: waited for until five hold both locks, or that long
    const both = async () => (await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/order-locks?entry=${toHex(A.eid)}`).then((r) => (r.status === 200 ? r.json() : null))))).filter((x) => x && x.stake && x.fee).length;
    for (const end = Date.now() + 75_000; Date.now() < end && await both() < 5;) await wait(500);
    await wait(2000);
    const sign = { A: ok(await doors(A)), Afee: ok(await doors(A, '&lock=fee')) };
    console.log('MEASURED', JSON.stringify({ askedBetween, sign }));
    assert.ok(askedBetween >= 5, `the return was asked between: ${askedBetween}`);
    assert.ok(sign.A >= 5, `the stake comes back: ${sign.A}`);
    assert.ok(sign.Afee >= 5, `the fee comes back: ${sign.Afee}`);
  } finally { globalThis.fetch = real; await w.close(); }
});
