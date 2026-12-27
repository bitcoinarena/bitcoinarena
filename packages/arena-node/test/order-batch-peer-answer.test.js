// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ANOTHER SEAT'S ANSWER IS CHECKED WHERE IT ARRIVES (kanban #6739). Seven seats of one version-40 book round; each case leads one batch
// while ONE seat answers GET /batch-proposal or POST /batch-void-ask with a field of a wrong type. The leading seat takes that as a junk
// field or as no answer and certifies its batch; an honest answer passes as before.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';

process.env.ARENA_DONATION_NETWORK ||= 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT ||= '999999999';
const B = 500;
const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-peeranswer', outcomes: [...UP_DOWN_OUTCOMES] });
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients),
  entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const NO_TEXT = { toString: 1, valueOf: 1 };   // an object where a text belongs

let w, players = 0;
before(async () => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  w = await lockRound({ port, n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
});
after(async () => { await w?.close(); });

const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
const player = () => { players++; return { ...LOSER, name: `peeranswer-${players}`, key: b32(0xd0 + players), worldSecret: b32(0) }; };
/** Batch k's record with nothing in it, signed by the seat that leads k. */
const emptyPending = (d, k) => {
  const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: [] });
  const sig = toHex(schnorr.sign(id, d.round.identity.secret));
  return { k: String(k), batchId: toHex(id), record: { k: String(k), orders: [], cancels: [], sells: [], leader: toHex(d.round.pubkey), leaderSig: sig }, ownSig: sig };
};

/**
 * Two orders cross, then batch k is led. `odd({ M, X, L, k })` changes what a seat does - M leads batch k-1, L leads k, X is any third
 * seat - and answers how often the change was used. An answer that is refused counts as silence: from X the batch is certified with the
 * others, from k-1's own leader k waits as it does for a silent one.
 */
async function led(odd = () => null) {
  await lockAndPlay(w, player(), { noMarks: true, pick: YES, order: { price: 70000n } });
  await lockAndPlay(w, player(), { noMarks: true, pick: NO, order: { price: 35000n } });
  const k = Math.floor(testNow() / B) + 2;
  const L = leaderOf(k), M = leaderOf(k - 1), X = w.nodes.find((d) => d !== L && d !== M);
  const used = odd({ M, X, L, k });
  try {
    while (testNow() < (k + 1) * B + 20) await wait(5);
    const got = await L.orderBook.lead(w.rid, k).catch((e) => ({ ok: false, why: `lead threw: ${e.message}` }));
    await wait(500);   // what is still on its way is read too
    return { got, used: used && used() };
  } finally { for (const d of w.nodes) for (const name of ['proposal', 'voidAsk', 'applyVoid']) Reflect.deleteProperty(d.orderBook, name); }
}
const answers = (seat, change) => {
  const real = seat.orderBook.proposal.bind(seat.orderBook);
  let n = 0;
  seat.orderBook.proposal = (r, k) => { n++; return change(real(r, k)); };
  return () => n;
};
const certified = ({ got, used }) => {
  assert.equal(got.ok, true, got.why);
  assert.equal(got.certified, true, JSON.stringify(got.refused));
  assert.equal(got.orderIds.length >= 2, true, `both orders are in the batch: ${JSON.stringify(got)}`);
  if (used !== null) assert.ok(used > 0, 'the odd answer was given');
};
/** The lead ended with its own answer (not a throw), and the odd answer was read. */
const ended = ({ got, used }) => {
  assert.doesNotMatch(String(got.why), /^lead threw/);
  assert.ok(used > 0, 'the odd answer was given');
};

test('seven honest answers: the batch is certified', { timeout: 110000 }, async () => {
  certified(await led());
});

test('a seat field of a wrong type counts as no answer', { timeout: 60000 }, async () => {
  certified(await led(({ X }) => answers(X, (p) => ({ ...p, seat: NO_TEXT }))));
});

test('a pending item whose k has a wrong type is skipped', { timeout: 60000 }, async () => {
  certified(await led(({ X }) => answers(X, (p) => ({ ...p, pending: [{ k: NO_TEXT }] }))));
});

test('orders that are no list count as no answer', { timeout: 60000 }, async () => {
  certified(await led(({ X }) => answers(X, (p) => ({ ...p, orders: 5 }))));
});

test('a pending item whose batch id is a list is not taken', { timeout: 60000 }, async () => {
  certified(await led(({ M, X, k }) => { const x = emptyPending(M, k - 1); return answers(X, (p) => ({ ...p, pending: [{ ...x, batchId: [x.batchId] }] })); }));
});

test('a void-ask answer whose batch id has a wrong type is read past', { timeout: 60000 }, async () => {
  ended(await led(({ M, k }) => {
    answers(M, (p) => ({ ...p, pending: [emptyPending(M, k - 1)] }));
    let n = 0;
    M.orderBook.voidAsk = async () => { n++; return { ok: true, fresh: false, certificate: [], batchId: NO_TEXT }; };
    return () => n;
  }));
});

test('what reading an answer throws is caught', { timeout: 60000 }, async () => {
  const { used } = await led(({ M, L, k }) => {
    answers(M, (p) => ({ ...p, pending: [emptyPending(M, k - 1)] }));
    let n = 0;
    L.orderBook.applyVoid = () => { n++; throw new Error('a store that fails'); };
    return () => n;
  });
  assert.ok(used > 1, `the void was tried as the answers came in: ${used}`);
});
