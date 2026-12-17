// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5190 (measured 2026-12-17 on testnet4): 48 Up/Down orders with no fill, in 15 rounds of 2026-12-16, never got their locks back.
// Their seats' /standing says "refund: its locks come back whole by the return door", but GET /forfeit answers "that order is in a batch
// not decided yet: its locks wait for it" at every seat that holds a LAPSED batch naming (or filling) the order - for good, since no seat may
// sign a lapsed batch late. The seats without that batch cannot reach the threshold alone, so the player's stake waits for its lock's
// expiry ("waiting" in the wallet). #5162 opened the share door from G = final_after + 30 min (ruling #4408) for the same lapsed batch, as
// the settlement's #bookPlan reads the book; the return door kept refusing. From G it now reads the book the same way: an order held only by
// a lapsed batch is decided by the certified book - unfilled, its locks come back whole. Before G a lapsed batch still holds it (#4493).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { encodeAttestation } from '../../arena-protocol/src/attested.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { RETURN_G_MS } from '../src/forfeit.js';
import { GATHER_DEADLINE_MS } from '../src/settlement.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5190', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const [A0, A1] = UPDOWN.attestors;
const player = (n) => ({ ...LOSER, name: `l5190${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });
const cents = (c) => ({ price: BigInt(c) * 1000n });

test('#5190: from G an order held only by a lapsed batch gets its locks back whole at the return door; before G it waits (#4493)', { timeout: 170000 }, async () => {
  const w = await lockRound({ n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const order = (n, outcome, c) => lockAndPlay(w, player(n), { noMarks: true, pick: outcome, order: cents(c) });
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const back = async (d, e, lock = '') => { const r = await fetch(`${base(d)}/forfeit?round=${rid}&entry=${toHex(e.eid)}${lock}`); return r.status === 200 ? '200' : `${r.status} ${(await r.text()).trim().slice(0, 80)}`; };
  try {
    // R rests on the book (certified in b0, nothing crosses it)
    const R = await order(0, YES, 70);
    const k0 = Math.floor(testNow() / B) + 1;
    await untilCutoff(k0);
    const b0 = await leaderOf(k0).orderBook.lead(w.rid, k0);
    assert.equal(b0.ok, true, b0.why);
    // Y crosses R. Batch k = {Y} is signed by FOUR seats only (the threshold is five) - as live under load: it is never certified and lapses
    const Y = await order(1, NO, 40);
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const Lk = leaderOf(k);
    const signers = [Lk, ...w.nodes.filter((d) => d !== Lk).slice(0, 3)];
    const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [toHex(Y.eid)] });
    const recK = { k: String(k), orders: [toHex(Y.eid)], cancels: [], sells: [], leader: toHex(Lk.round.pubkey), leaderSig: toHex(schnorr.sign(id, Lk.round.identity.secret)) };
    for (const d of signers) await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(recK) });
    assert.ok(signers.every((d) => d.orderBook.batchState(w.rid, k) === 'SIGNED'), 'k signed by its four');
    skipTo((k + 1) * B + 10000 + 50);   // k lapses (BATCH_LAPSE_MS)
    // RESOLUTION: Up - R picked it, so this is no "nobody picked it" refund; neither order filled on the certified book
    skipTo(Number(w.c.entryCloseMs) + 2 * B + 10);
    await closeRound(w, { window: false });
    const body = { roundId: w.rid, outcome: YES, observedAtMs: w.c.entryCloseMs + 1n };
    await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/outcome?round=${rid}`, { method: 'POST', body: encodeAttestation({ ...body, signatures: [A0, A1].map((a) => attestorSign(a, body)) }) })));
    const o = await (await fetch(`${base(w.nodes[0])}/outcome?round=${rid}`)).json();
    skipTo(Number(o.finalAtMs) + 100);
    const held = signers.map((d) => d.orderBook.standing(w.rid, Y.eid));
    assert.ok(held.every((s) => s.inPending && s.lapsedOnly && !s.filled), `the four hold Y for the lapsed batch only: ${JSON.stringify(held)}`);
    // BEFORE G (#4493): the seats holding the lapsed batch refuse, the other three cannot reach five - no return
    const before = { Y: await back(signers[0], Y), R: await back(signers[0], R) };
    assert.match(before.Y, /^409 that order is in a batch not decided yet/, `Y before G: ${before.Y}`);
    assert.match(before.R, /^409 that order is in a batch not decided yet/, `R before G: ${before.R}`);
    // FROM G: the return door reads the book as the settlement does - Y and R unfilled, both locks of each back whole
    const G = Number(windowsOf(w.c).finalAfterMs) + 30 * 60 * 1000;
    skipTo(Math.max(G, testNow()) + 1000);
    const after = { Y: [await back(signers[0], Y), await back(signers[0], Y, '&lock=fee')], R: [await back(signers[1], R), await back(signers[1], R, '&lock=fee')] };
    console.log('  MEASURED #5190:', JSON.stringify({ k, before, after }));
    assert.deepEqual(after.Y, ['200', '200'], `Y's locks from G: ${after.Y}`);
    assert.deepEqual(after.R, ['200', '200'], `R's locks from G: ${after.R}`);
  } finally { await w.close(); }
});

test('#5190: the return door\'s G is the settlement\'s G', () => { assert.equal(RETURN_G_MS, GATHER_DEADLINE_MS); });
