// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AUDIT entry a9-1-1: A PLAYER'S PADDED SELL MAKES A SEAT'S /batch-proposal UNREADABLE BY ITS PEERS.
// POST /sell (order-batch.js ask) stores the WHOLE JSON body of a signed sell - JSON.stringify(body), extra fields and all - up to the door's
// 8 MiB body limit (order-batch.js:385). GET /batch-proposal (server.js:12531 -> proposal(), order-batch.js:467) serves those stored bodies
// back verbatim. Every peer reads another seat's proposal with jsonUpTo(BODY_MOST=8 MiB) (order-batch.js:1087 / #syncOnce :1539); past that cap
// it throws and the peer counts that seat as UNHEARD. A player whose one order is filled signs two ordinary sells of it and pads each with
// ~4.5 MiB of junk: the seat now serves a proposal over 8 MiB, so no peer can read it. Its orders then never reach the certificate threshold
// of seats, so nothing in its book certifies, and every player's order on that seat stops trading until the close. It costs the player one
// small order and nothing per sell (a sell that never fills owes nothing).
// SAFE: a seat's /batch-proposal is always within the 8 MiB a peer reads (a padded sell is refused, or only its own fields are kept).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { sellId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { jsonUpTo, BODY_MOST } from '../src/body-read.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-audit-a9-1-1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `pad${n}`, key: b32(0xa0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('audit a9-1-1: a filled order\'s padded sells keep a seat\'s /batch-proposal within the 8 MiB a peer reads', { timeout: 150000 }, async () => {
  const w = await lockRound({ n: 2, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const batch = async () => {
    const k = Math.floor(testNow() / B);
    while (testNow() < (k + 1) * B + 20) await wait(5);
    return w.nodes.find((d) => d.orderBook.leads(w.rid, k)).orderBook.lead(w.rid, k);
  };
  const PAD = 'x'.repeat(4_500_000);
  const sign = (E, n) => { const s = { entry: toHex(E.eid), outcome: YES, price: '90000', sharesMsat: '1000', nonce: String(n) };
    s.signature = toHex(ed25519.sign(sellId({ roundId: w.rid, entryId: E.eid, outcome: YES, price: 90000n, sharesMsat: 1000n, nonce: BigInt(n) }), E.session));
    return { ...s, pad: PAD }; };
  try {
    // P buys YES and the attacker's second key takes the other side; one batch fills P so its YES share is sellable
    const P = await order(1, YES, 60); await order(2, NO, 55);
    const b0 = await batch(); assert.equal(b0.certified, true, b0.why);
    for (const d of w.nodes) { const L = d.orderBook.ledger(w.rid); assert.ok(L.positions.get(toHex(P.eid)).shares[YES] > 0n, 'P never filled'); }

    // the attacker posts two ordinary, validly signed sells of P - each padded - to seat 0's real door
    const posted = [];
    for (const n of [1, 2]) {
      const r = await fetch(`http://127.0.0.1:${w.nodes[0].port}/sell?round=${toHex(w.rid)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sign(P, n)) });
      posted.push(r.status); await r.text();
    }
    console.log('  PADDED /sell answers at seat 0:', JSON.stringify(posted));
    assert.ok(posted.every((s) => s === 201 || s === 200), `the seat refused the padded sells: ${JSON.stringify(posted)} - if so, the door is already safe`);

    // a peer reads seat 0's proposal exactly as lead()/#syncOnce do: GET /batch-proposal, then jsonUpTo(BODY_MOST)
    const k = Math.floor(testNow() / B) + 1;
    const r = await fetch(`http://127.0.0.1:${w.nodes[0].port}/batch-proposal?round=${toHex(w.rid)}&k=${k}`);
    const len = Number(r.headers.get('content-length'));
    console.log('  /batch-proposal content-length at seat 0:', len, 'BODY_MOST:', BODY_MOST);
    let readable = true, why = '';
    try { await jsonUpTo(r, BODY_MOST); } catch (e) { readable = false; why = e.message; }
    console.log('  PEER CAN READ IT:', readable, why);
    // SAFE: a peer can always read a seat's proposal within the cap. On BASE the padded sells push it over 8 MiB and the read throws,
    // so the peer counts seat 0 as unheard and its orders never reach the certificate threshold - the book freezes.
    assert.ok(readable, `seat 0's /batch-proposal is ${len} bytes, past the ${BODY_MOST} a peer reads (jsonUpTo threw: ${why}): no peer can read its orders, so its book never certifies`);
  } finally { await w.close(); }
});
