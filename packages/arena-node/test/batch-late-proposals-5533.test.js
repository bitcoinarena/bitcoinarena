// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// RULED #5533 (a), comment 16583: a seat keeps the signed proposals carried with a batch record beside it and serves them with it, so a seat
// that missed batch k signs it late on the same evidence as an in-time signer. Order X is verified at three seats only, so the threshold of
// proposals cannot trade it and a set that leaves it out is justified only by the proposals it carries.
import { test } from 'node:test';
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

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-5533', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n };
const B = 500;
const player = (n) => ({ ...LOSER, name: `o${n}`, key: b32(0xc0 + n), worldSecret: b32(0) });
const flip = (hex) => hex.slice(0, -1) + (hex.at(-1) === '0' ? '1' : '0');

/** Seven seats on one book round, every batch decided by hand: the doors the late signer is asked through, as helpers. */
async function sevenSeats(round = ROUND, opts = {}) {
  const w = await lockRound({ ...opts, n: 7, stakeMsat: 10_000n, round, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const seatOf = (d) => toHex(d.round.pubkey);
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const proposalsAt = (k) => Promise.all(w.nodes.map(async (d) => (await fetch(`${base(d)}/batch-proposal?round=${rid}&k=${k}`)).json()));
  const signed = (k, orders, reports) => {
    const L = leaderOf(k);
    const record = { k: String(k), orders, cancels: [], sells: [], leader: seatOf(L),
      ...(reports ? { reports: reports.map((p) => ({ seat: p.seat, orders: p.orders, ...(p.events ? { events: p.events } : {}), signature: p.signature })) } : {}) };
    record.leaderSig = toHex(schnorr.sign(bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: orders }), L.round.identity.secret));
    return record;
  };
  const postBatch = (d, record) => fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(record) }).then(async (r) => (r.ok ? r.json() : { ok: false, why: (await r.text()).trim() }));
  const askLate = async (asker, d, k, record, sigs) => {
    const ask = { ...asker.orderBook.voidAskFor(w.rid, k, record), record, sigs };
    const r = await fetch(`${base(d)}/batch-void-ask?round=${rid}&k=${k}`, { method: 'POST', body: JSON.stringify(ask) });
    return r.ok ? { status: r.status, ...(await r.json()) } : { status: r.status, why: (await r.text()).trim() };
  };
  const pastCutoff = async (k, by) => { skipTo((k + 1) * B + by); await wait(5); };
  return { w, rid, base, seatOf, leaderOf, proposalsAt, signed, postBatch, askLate, pastCutoff };
}

test('#5533 late signing on the carried proposals: served with the record, pulled from a peer, junk ignored, omission still refused, "not yet" without them', { timeout: 170000 }, async () => {
  const { w, rid, base, seatOf, leaderOf, proposalsAt, signed, postBatch, askLate, pastCutoff } = await sevenSeats();
  try {
    // k: led by a seat not holding X; X's locks verified at three other seats, the ones partitioned from k's set
    const k = Math.floor(testNow() / B) + 30;
    const L = leaderOf(k);
    const xIdx = w.nodes.map((d, i) => i).filter((i) => w.nodes[i] !== L).slice(0, 3);
    const A = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: { price: 60000n } });
    await lockAndPlay(w, player(1), { noMarks: true, pick: NO, order: { price: 70000n }, only: xIdx });
    assert.ok(testNow() < (k + 1) * B, 'the orders were placed after k\'s cutoff');
    await pastCutoff(k, 20);
    const pk = await proposalsAt(k);
    const record = signed(k, [toHex(A.eid)], pk);
    const parted = xIdx.map((i) => w.nodes[i]);
    const inTime = w.nodes.filter((d) => !parted.includes(d));
    const answers = await Promise.all(inTime.map((d) => postBatch(d, record)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    const sigs = answers.map((a) => ({ seat: a.seat, signature: a.signature }));
    await pastCutoff(k, B + 20);
    const asker = inTime.find((d) => d !== L);

    // 1. THE PEER PULL OF k CARRIES THE PROPOSALS, and a partitioned seat asked with that record signs k late
    const pulled = (await proposalsAt(k + 1)).find((p) => p.seat === seatOf(asker)).pending.find((x) => x.k === String(k));
    assert.equal((pulled.record.reports || []).length, 7, 'the stored record of k was served without its proposals');
    const late1 = await askLate(asker, parted[0], k, pulled.record, sigs);
    assert.ok(late1.signed, JSON.stringify(late1));

    // 2. A RECORD SERVED WITHOUT THEM: the seat asks the other seats for k's proposals, and signs
    const { reports: _dropped, ...bare } = pulled.record;
    const late2 = await askLate(asker, parted[1], k, bare, sigs);
    assert.ok(late2.signed, JSON.stringify(late2));

    // 3. A FORGED PROPOSAL AND A STRANGER'S ARE IGNORED: the valid ones still carry the evidence
    const stranger = schnorr.utils.randomSecretKey();
    const junk = [{ seat: toHex(schnorr.getPublicKey(stranger)), orders: [], signature: toHex(schnorr.sign(new Uint8Array(32), stranger)) },
      ...pulled.record.reports.map((p) => (p.seat === seatOf(asker) ? { ...p, signature: flip(p.signature) } : p))];
    const late3 = await askLate(asker, parted[2], k, { ...bare, reports: junk }, sigs);
    assert.ok(late3.signed, JSON.stringify(late3));
    const cert = { record: pulled.record, sigs: [...sigs, ...[late1, late2, late3].map((a) => ({ seat: a.seat, signature: a.signed }))] };
    const taken = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify(cert) }).then((r) => r.ok)));
    assert.ok(taken.every(Boolean), 'k\'s certificate was refused at a seat');

    // 3b. THE VOID-ASK REPLY THAT HANDS OUT k'S RECORD CARRIES ITS PROPOSALS (ruling point 2)
    const reply = await askLate(asker, inTime.find((d) => d !== asker), k, pulled.record, sigs);
    assert.ok(reply.certificate && reply.record, JSON.stringify(reply));
    assert.equal((reply.record.reports || []).length, 7, 'the void-ask reply handed out k\'s record without its proposals');

    // 4. THE OMISSION CHECK STANDS: a late set leaving out an order the proposals name is not signed, and the seat declines it
    const k2 = Math.floor(testNow() / B) + 6;
    const C = await lockAndPlay(w, player(2), { noMarks: true, pick: YES, order: { price: 55000n } });
    assert.ok(testNow() < (k2 + 1) * B, 'C was placed after k2\'s cutoff');
    await pastCutoff(k2, B + 20);
    const pk2 = await proposalsAt(k2);
    const omitting = signed(k2, [], pk2);
    const decliner = inTime.find((d) => d !== asker && d !== leaderOf(k2));
    const late4 = await askLate(asker, decliner, k2, omitting, []);
    assert.ok(!late4.signed, JSON.stringify(late4));
    assert.ok(late4.declined, JSON.stringify(late4));

    // 5. "NOT YET" WHEN NO SEAT HOLDS THEM: no seat stored k3, so a record without proposals finds none; the seat neither signs nor
    //    declines, and asked again with the proposals it signs
    const k3 = Math.floor(testNow() / B) + 6;
    await pastCutoff(k3, B + 20);
    const pk3 = await proposalsAt(k3);
    const withC = signed(k3, [toHex(C.eid)], pk3);
    const { reports: _none, ...withoutProposals } = withC;
    const late5 = await askLate(asker, parted[0], k3, withoutProposals, []);
    assert.equal(late5.status, 409, JSON.stringify(late5));
    assert.match(late5.why, /not yet/);
    // 5b. AND BELOW VERSION 40 TOO WHEN THE SET LEAVES OUT NOTHING THIS SEAT REPORTED (ruling point 4 is unconditional): without the
    //     proposals it cannot judge the orders the other seats reported
    const clean = inTime.find((d) => d !== asker && d !== decliner && d !== leaderOf(k3));
    const late5b = await askLate(asker, clean, k3, withoutProposals, []);
    assert.equal(late5b.status, 409, JSON.stringify(late5b));
    assert.match(late5b.why, /not yet/);
    const late6 = await askLate(asker, parted[0], k3, withC, []);
    assert.ok(late6.signed, JSON.stringify(late6));
    console.log('  MEASURED #5533:', JSON.stringify({ k, parted: xIdx, late: [late1, late2, late3, late6].map((a) => !!a.signed), reply: reply.record.reports.length, omitted: !!late4.declined, notYet: [late5.why.slice(0, 120), late5b.status] }));
  } finally { await w.close(); }
});

test('#5533 version 40: the void-ask reply and GET /batch-reports carry the proposals; without them "not yet"', { timeout: 170000 }, async () => {
  const port = lockPort();
  port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const { w, rid, base, seatOf, leaderOf, proposalsAt, signed, postBatch, askLate, pastCutoff } = await sevenSeats({ ...ROUND, protocolVersion: 40, marketKind: 'book' }, { port });
  try {
    assert.equal(Number(w.c.protocolVersion), 40);
    const k = Math.floor(testNow() / B) + 30;
    const L = leaderOf(k);
    await pastCutoff(k, 20);
    const record = signed(k, [], await proposalsAt(k));
    const parted = w.nodes.filter((d) => d !== L).slice(0, 3);
    const inTime = w.nodes.filter((d) => !parted.includes(d));
    const answers = await Promise.all(inTime.map((d) => postBatch(d, record)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    const sigs = answers.map((a) => ({ seat: a.seat, signature: a.signature }));
    await pastCutoff(k, B + 20);
    const asker = inTime.find((d) => d !== L);
    const pulled = (await proposalsAt(k + 1)).find((p) => p.seat === seatOf(asker)).pending.find((x) => x.k === String(k));
    assert.equal((pulled.record.reports || []).length, 7, 'the peer pull of k came without its proposals');

    // THE REPLY OF AN IN-TIME SIGNER hands out its record of k for the decision, with the proposals it was signed on
    const reply = await askLate(asker, inTime.find((d) => d !== asker), k, pulled.record, sigs);
    assert.ok(reply.signed && reply.record, JSON.stringify(reply));
    assert.equal((reply.record.reports || []).length, 7, 'the void-ask reply handed out k\'s record without its proposals');
    const kept = await (await fetch(`${base(asker)}/batch-reports?round=${rid}&k=${k}`)).json();
    assert.equal(kept.reports.length, 7);

    // NO SEAT HOLDS k2's PROPOSALS: asked with a record without them, a seat answers "not yet"
    const k2 = Math.floor(testNow() / B) + 6;
    await pastCutoff(k2, B + 20);
    const { reports: _none, ...withoutProposals } = signed(k2, [], await proposalsAt(k2));
    const notYet = await askLate(asker, parted[0], k2, withoutProposals, []);
    assert.equal(notYet.status, 409, JSON.stringify(notYet));
    assert.match(notYet.why, /not yet/);
    console.log('  MEASURED #5533 v40:', JSON.stringify({ pulled: pulled.record.reports.length, reply: reply.record.reports.length, kept: kept.reports.length, notYet: notYet.status }));
  } finally { await w.close(); }
});

test('#5533 the leader\'s own late signature does not take lead() past its limit: no peer round that cannot end before cutoff + min(maxLag, n x interval)', { timeout: 170000 }, async () => {
  const { w, signed, postBatch, leaderOf, pastCutoff } = await sevenSeats();
  try {
    const k = Math.floor(testNow() / B) + 30, pk = k - 1;
    const L = leaderOf(k), P = leaderOf(pk);
    const { needed } = L.orderBook.market(w.rid);
    // pk signed by fewer than the threshold, P among them; L never got it. Below version 40 a set may come without proposals, so no seat
    // holds pk's and L's own late signature would ask the peers for them
    const signers = [P, ...w.nodes.filter((d) => d !== P && d !== L)].slice(0, needed - 2);
    await pastCutoff(pk, 20);
    const record = signed(pk, [], null);
    const answers = await Promise.all(signers.map((d) => postBatch(d, record)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    // L's GET /batch-reports gets no answer: each would hold it the whole fetch timeout
    const fetcher = L.orderBook.fetcher;
    L.orderBook.fetcher = (url, opts) => (String(url).includes('/batch-reports?')
      ? new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      : fetcher(url, opts));
    const limit = L.orderBook.cutoffOf(k) + Math.min(L.orderBook.maxLagMs, w.nodes.length * B);
    await pastCutoff(k, 1460);
    const led = await L.orderBook.lead(w.rid, k);
    const ended = testNow();
    console.log('  MEASURED #5533 lead:', JSON.stringify({ startedAfterCutoff: 1460, endedAfterCutoff: ended - L.orderBook.cutoffOf(k), limitAfterCutoff: limit - L.orderBook.cutoffOf(k), led: led.ok ? 'ok' : led.why.slice(0, 100) }));
    assert.ok(ended < limit, `lead(${k}) ended ${ended - limit} ms past its limit`);
  } finally { await w.close(); }
});
