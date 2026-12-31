// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q91-collusion-entry 1: POST /refused-lock KEEPS A CERTIFIED ORDER'S STAKE LOCK AS "REFUSED" AT THE SEAT THAT MISSED THE ORDER.
// An order-book market (7 seats, 5-of-7). An order reaches 6 seats (seat d is down / restarting while the page posts), batch k holding it is
// certified by the others. Seat d is back after the entry close + unenteredGraceMs (120 s) and before its book read replays the order. Anyone
// (a stranger, or the order's own player) posts the order's public handout and its public lock fields (GET /handout, GET /order-locks) to d's
// POST /handout and POST /refused-lock. d holds no entry of that player, the round is closed long enough (unenteredReturnOfRound), and
// the #4079 peer ask is head-to-head only, #2547 drain only, #3750 other rounds only - so d keeps the lock "for its return" (201).
// From then on returnedHere (#1639) refuses that lock at d's certified replay (order-batch.js #replay -> server.js replayOrder ->
// takeStakeLock): d holds the certified batch with an order that is never whole there, for good, and builds no settlement the others
// sign. With two colluding seats that withhold their settlement signature, 4 honest signers stay below 5: the market never settles, and
// at lock expiry every stake goes back to its player - the colluding losing trader gets his stake back, the winner loses his winnings.
// SAFE: a lock a certified batch of this round names as an order's stake is settled with the round; d replays it after the post as without it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const player = (n) => ({ ...LOSER, name: `q91c${n}`, key: b32(0x70 + n), worldSecret: b32(0) });
const CONTROL = process.env.Q91_CONTROL === '1';
const MISSED = 3;   // seat d's index: never reached by the page's posts for order 1

test('q91-collusion-entry-1: a certified order\'s stake lock posted to POST /refused-lock at the seat that missed it is still replayed there', { timeout: 110000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 3600000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const { fetch } = globalThis;
  try {
    for (const d of w.nodes) d.orderBook.intervalMs = 1000;
    const d = w.nodes[MISSED];
    // d is away until after the entry close: nothing reaches its doors, also not what the other seats hand on (kanban #6087, #7865)
    let away = true;
    globalThis.fetch = (url, ...more) => (away && String(url).startsWith(`http://127.0.0.1:${d.port}/`) ? Promise.reject(new Error('seat d is away')) : fetch(url, ...more));
    const o1 = await lockAndPlay(w, player(1), { noMarks: true, pick: YES, order: { price: 55_000n }, unreached: [MISSED] });
    await lockAndPlay(w, player(2), { noMarks: true, pick: NO, order: { price: 50_000n }, unreached: [MISSED] });
    assert.equal(!!d.round.entry(o1.eid), false, 'precondition: seat d never got order 1');
    const B = 1000;
    let k = Math.floor(testNow() / B);
    while (d.orderBook.leads(w.rid, k) || d.orderBook.leads(w.rid, k - 1)) k += 1;   // nor the batch before: its leader's set would still be waited for
    while (testNow() < (k + 1) * B) await wait(5);
    const leader = w.nodes.find((x) => x.orderBook.leads(w.rid, k));
    const got = await leader.orderBook.lead(w.rid, k);
    assert.equal(got.ok, true, got.why);
    assert.equal(got.certified, true, `batch ${k} was not certified: ${JSON.stringify(got.refused)}`);
    const certAtLeader = leader.orderBook.certificates(w.rid).find((c) => c.record.orders.includes(toHex(o1.eid)));
    assert.ok(certAtLeader, 'precondition: a certified batch holds order 1');

    // seat d is back only after the entry close + the unentered grace (120 s), before its book read ran
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    away = false;
    const dBase = `http://127.0.0.1:${d.port}`;
    let posted = null;
    if (!CONTROL) {
      // THE STRANGER: the order's handout and its lock fields are public at any seat that holds it
      const other = `http://127.0.0.1:${leader.port}`;
      const hb = new Uint8Array(await (await fetch(`${other}/handout?id=${toHex(o1.entry.vssSharesRef)}`)).arrayBuffer());
      const h = await fetch(`${dBase}/handout`, { method: 'POST', body: hb });
      const hText = (await h.text()).slice(0, 120);
      const r = await fetch(`${dBase}/refused-lock?round=${toHex(w.rid)}`, { method: 'POST',
        body: JSON.stringify({ outpoint: `${toHex(o1.outpoint.txid)}:${o1.outpoint.outIdx}`, fields: lockFieldsToJson(o1.fields) }) });
      posted = { handout: [h.status, hText], refusedLock: [r.status, (await r.text()).slice(0, 160)] };
    }
    // d reads the book from its peers and replays what it misses (twice)
    await d.orderBook.carry(w.rid);
    await wait(300);
    await d.orderBook.carry(w.rid);
    const op = `${toHex(o1.outpoint.txid)}:${o1.outpoint.outIdx}`;
    const facts = { control: CONTROL, posted,
      atD: { entry: !!d.round.entry(o1.eid), stakeLock: !!d.round.stakeLock(o1.eid), keptAsRefused: !!(d.round.refusedLockAt && d.round.refusedLockAt(op)),
        certifiedBatchHeld: d.orderBook.certificates(w.rid).some((c) => c.record.orders.includes(toHex(o1.eid))) },
      atLeader: { stakeLock: !!leader.round.stakeLock(o1.eid) } };
    console.log('  FACTS (q91-collusion-entry-1):', JSON.stringify(facts));
    assert.ok(d.round.stakeLock(o1.eid), `seat d can never hold the stake lock of an order a certified batch names: it kept that lock for its return `
      + `(${JSON.stringify(posted)}) and refuses it at the replay - ${JSON.stringify(facts.atD)}`);
  } finally { globalThis.fetch = fetch; await w.close(); }
});
