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
import { holdClock, releaseClock, skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { OrderBook, BATCH_FETCH_MS, LEAD_MARGIN_MS } from '../src/order-batch.js';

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
    holdClock();   // k's cutoff does not come while the orders are placed, however slow the machine (kanban #7792)
    const k = Math.floor(testNow() / B) + 30;
    const L = leaderOf(k);
    const xIdx = w.nodes.map((d, i) => i).filter((i) => w.nodes[i] !== L).slice(0, 3);
    const A = await lockAndPlay(w, player(0), { noMarks: true, pick: YES, order: { price: 60000n } });
    await lockAndPlay(w, player(1), { noMarks: true, pick: NO, order: { price: 70000n }, only: xIdx });
    releaseClock();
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
    holdClock();
    const k2 = Math.floor(testNow() / B) + 6;
    const C = await lockAndPlay(w, player(2), { noMarks: true, pick: YES, order: { price: 55000n } });
    releaseClock();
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

/**
 * L leads k while pk, signed by fewer than the threshold and never by L, is pending. Below version 40 a set may come without proposals, so no
 * seat holds pk's, and L's own late signature of pk would ask the peers for them; L's GET /batch-reports gets no answer, so that round takes
 * the whole fetch timeout. `leftAtOwnAsk`: L's clock is set that many ms before its limit D when its own void ask of pk begins.
 * L is back less than 100 ms before D: past D it gets two more turns, as a busy machine is late once, a seat that waits too long each time (kanban #7793).
 */
async function leadPastPending({ startAfterCutoff = 20, leftAtOwnAsk = null }, turn = 1) {
  const { w, signed, postBatch, leaderOf, pastCutoff } = await sevenSeats();
  try {
    const k = Math.floor(testNow() / B) + 30, pk = k - 1;
    const L = leaderOf(k), P = leaderOf(pk);
    const { needed } = L.orderBook.market(w.rid);
    const signers = [P, ...w.nodes.filter((d) => d !== P && d !== L)].slice(0, needed - 2);
    await pastCutoff(pk, 20);
    const record = signed(pk, [], null);
    const answers = await Promise.all(signers.map((d) => postBatch(d, record)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    const cutoff = L.orderBook.cutoffOf(k), limit = cutoff + Math.min(L.orderBook.maxLagMs, w.nodes.length * B);
    const fetcher = L.orderBook.fetcher, now = L.orderBook.now, voidAsk = L.orderBook.voidAsk.bind(L.orderBook);
    let asked = false, frozen = null, by = null, late = false;
    L.orderBook.fetcher = (url, opts) => {
      if (!String(url).includes('/batch-reports?')) return fetcher(url, opts);
      asked = true; frozen = null;
      return new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    };
    if (leftAtOwnAsk !== null) {
      L.orderBook.now = () => frozen ?? now();
      L.orderBook.voidAsk = async (rid, at, ask, opts) => {
        if (opts && Number.isFinite(opts.by)) { by = opts.by; late = testNow() > by - leftAtOwnAsk; skipTo(by - leftAtOwnAsk); frozen = by - leftAtOwnAsk; }
        try { return await voidAsk(rid, at, ask, opts); } finally { frozen = null; }
      };
    }
    await pastCutoff(k, startAfterCutoff);
    const led = await L.orderBook.lead(w.rid, k);
    const ended = testNow();
    const got = { startAfterCutoff, leftAtOwnAsk, asked, endedAfterCutoff: ended - cutoff, limitAfterCutoff: limit - cutoff, led: led.ok ? 'ok' : led.why.slice(0, 100) };
    console.log('  MEASURED #5533 lead:', JSON.stringify(got));
    if (leftAtOwnAsk !== null) {
      assert.equal(by, limit, 'L\'s own void ask did not carry its limit');
      assert.ok(!late, `L reached its own void ask less than ${leftAtOwnAsk} ms before its limit`);
    }
    if (ended < limit) return got;
    assert.ok(turn < 3, `lead(${k}) ended ${ended - limit} ms past its limit, the third time in a row`);
  } finally { await w.close(); }
  return leadPastPending({ startAfterCutoff, leftAtOwnAsk }, turn + 1);
}

test('#5533 the leader\'s own late signature does not take lead() past its limit: no peer round that cannot end before cutoff + min(maxLag, n x interval)', { timeout: 170000 }, async () => {
  await leadPastPending({ startAfterCutoff: 1460 });
});

// RULED 16690: in time is LEAD_MARGIN_MS = 50 ms before D. The peer round (fetch timeout 1000 ms) runs only when it ends by D - 50: at 1050 ms
// left and more, not at 1000 ms, where it would end at D itself and lead() would come back past D
for (const left of [1000, 1050, 1051]) {
  test(`#5533 lead() ends before its limit when its own void ask begins ${left} ms before it`, { timeout: 170000 }, async () => {
    const got = await leadPastPending({ leftAtOwnAsk: left });
    assert.equal(got.asked, left - BATCH_FETCH_MS >= LEAD_MARGIN_MS, JSON.stringify(got));
  });
}

test('#5533 a seat that holds k only by its certificate keeps the proposals it carries and serves them at every door, after a reopen too', { timeout: 170000 }, async () => {
  const { w, rid, base, leaderOf, proposalsAt, signed, postBatch, askLate, pastCutoff } = await sevenSeats();
  const dir = mkdtempSync(join(tmpdir(), 'b5533-'));
  try {
    const k = Math.floor(testNow() / B) + 30;
    const L = leaderOf(k);
    await pastCutoff(k, 20);
    const record = signed(k, [], await proposalsAt(k));
    const U = w.nodes.find((d) => d !== L);
    const signers = w.nodes.filter((d) => d !== U);
    const answers = await Promise.all(signers.map((d) => postBatch(d, record)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    const sigs = answers.map((a) => ({ seat: a.seat, signature: a.signature }));
    const cert = { record, sigs };
    const taken = await Promise.all(w.nodes.map((d) => fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify(cert) }).then((r) => r.ok)));
    assert.ok(taken.every(Boolean), 'k\'s certificate was refused at a seat');
    const asker = signers.find((d) => d !== L);
    const ofK = (list) => (list.find((c) => c.k === String(k))?.record.reports || []).length;
    const exported = async (d) => {
      const all = await (await fetch(`${base(d)}/book-certificates?round=${rid}`)).json();
      const page = await (await fetch(`${base(d)}/book-certificates?round=${rid}&page=1`)).json();
      return [ofK(all.certificates), ofK(page.certificates)];
    };
    const served = {
      voidAsk: ((await askLate(asker, U, k, record, sigs)).record?.reports || []).length,
      kept: (await (await fetch(`${base(U)}/batch-reports?round=${rid}&k=${k}`)).json()).reports.length,
      exported: await exported(U),
      signerExported: await exported(asker),
    };

    // A CERTIFICATE'S PROPOSALS ARE KEPT ONLY WHERE THEY STAND: a stranger's and a forged one are dropped
    const k2 = Math.floor(testNow() / B) + 6;
    const U2 = w.nodes.find((d) => d !== leaderOf(k2) && d !== U);
    await pastCutoff(k2, 20);
    const record2 = signed(k2, [], await proposalsAt(k2));
    const answers2 = await Promise.all(w.nodes.filter((d) => d !== U2).map((d) => postBatch(d, record2)));
    assert.ok(answers2.every((a) => a.ok), JSON.stringify(answers2));
    const stranger = schnorr.utils.randomSecretKey();
    const junk = [{ seat: toHex(schnorr.getPublicKey(stranger)), orders: [], signature: toHex(schnorr.sign(new Uint8Array(32), stranger)) },
      { ...record2.reports[0], signature: flip(record2.reports[0].signature) }, ...record2.reports.slice(1)];
    const posted = await fetch(`${base(U2)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify({ record: { ...record2, reports: junk }, sigs: answers2.map((a) => ({ seat: a.seat, signature: a.signature })) }) });
    assert.ok(posted.ok, await posted.text());
    const keptJunk = (await (await fetch(`${base(U2)}/batch-reports?round=${rid}&k=${k2}`)).json()).reports.map((p) => p.seat);

    // REOPENED FROM ITS FILE: a fresh Round and OrderBook on U's stored rows serve the same proposals
    const file = join(dir, 'seat.db');
    await backup(U.round.db, file);
    const db = openStore(file);
    const round = new Round(db, () => testNow(), { plugins: U.orderBook.plugins });
    round.identity = U.round.identity;
    const book = new OrderBook(round, { plugins: U.orderBook.plugins, now: () => testNow(), intervalMs: B });
    const answer = await book.voidAsk(w.rid, k, { ...asker.orderBook.voidAskFor(w.rid, k, record), record, sigs });
    const reopened = {
      kept: book.reportsOf(w.rid, k).length,
      exported: [ofK(book.certificates(w.rid)), ofK(book.certificatesPage(w.rid).certificates)],
      voidAsk: answer.ok ? (answer.record?.reports || []).length : answer.why,
    };
    db.close();
    console.log('  MEASURED #5533 certificate only:', JSON.stringify({ served, keptJunk: keptJunk.length, reopened }));
    assert.deepEqual(served, { voidAsk: 7, kept: 7, exported: [7, 7], signerExported: [7, 7] });
    assert.deepEqual(keptJunk.sort(), record2.reports.slice(1).map((p) => p.seat).sort());
    assert.deepEqual(reopened, { kept: 7, exported: [7, 7], voidAsk: 7 });
  } finally { rmSync(dir, { recursive: true, force: true }); await w.close(); }
});

// kanban #5837 point 2: lead() asked with the record of whichever pending item came last, even when that seat served it without the
// proposals and an earlier seat served the same set with them. A record carrying proposals is preferred; the last one only when none does.
test('#5837 lead() asks with a pending record that carries proposals, not the last one served', { timeout: 170000 }, async () => {
  const { w, signed, postBatch, leaderOf, proposalsAt, pastCutoff } = await sevenSeats();
  try {
    const k = Math.floor(testNow() / B) + 30, pk = k - 1;
    const L = leaderOf(k);
    const { needed } = L.orderBook.market(w.rid);
    // the peers in the order lead() asks them; three signers of pk (fewer than the threshold, never L): the first with the proposals, the
    // last asked without them
    const byPort = (u) => w.nodes.find((d) => String(u).endsWith(`:${d.port}`));
    const order = L.orderBook.peersFor(w.rid).map(byPort).filter(Boolean);
    const signers = order.filter((d) => d !== L).slice(-(needed - 2));
    assert.equal(signers.length, needed - 2);
    await pastCutoff(pk, 20);
    const full = signed(pk, [], await proposalsAt(pk));
    const { reports: _r, ...bare } = full;
    const answers = await Promise.all(signers.map((d, i) => postBatch(d, i === 0 ? full : bare)));
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers));
    const served = await proposalsAt(k);
    const carried = signers.map((d) => (served.find((p) => p.seat === toHex(d.round.pubkey)).pending.find((x) => x.k === String(pk))?.record.reports || []).length);
    assert.deepEqual(carried, [7, ...signers.slice(1).map(() => 0)], 'the pending records were not served as the test set them up');
    const asks = [];
    const voidAsk = L.orderBook.voidAsk.bind(L.orderBook);
    L.orderBook.voidAsk = async (rid, at, ask, opts) => { if (String(at) === String(pk)) asks.push(ask); return voidAsk(rid, at, ask, opts); };
    // #5837 point 1: the void asks to the peers carry the leader's remaining budget, at most its own fetch timeout
    const budgets = [], fetcher = L.orderBook.fetcher;
    L.orderBook.fetcher = (url, opts) => {
      if (String(url).includes('/batch-void-ask?')) { try { budgets.push(JSON.parse(opts.body).budgetMs); } catch { budgets.push('unread'); } }
      return fetcher(url, opts);
    };
    await pastCutoff(k, 20);
    await L.orderBook.lead(w.rid, k);
    assert.ok(budgets.length > 0 && budgets.every((b) => Number.isSafeInteger(b) && b > 0 && b <= L.orderBook.fetchTimeoutMs), `the peers' void asks carried ${JSON.stringify(budgets)}`);
    const used = asks.map((a) => (a.record && Array.isArray(a.record.reports) ? a.record.reports.length : 0));
    console.log('  MEASURED #5837:', JSON.stringify({ carried, used }));
    assert.ok(used.length > 0, 'lead() made no void ask of the pending batch');
    assert.ok(used.every((n) => n === 7), `lead() asked with a record without its proposals: ${JSON.stringify(used)}`);
  } finally { await w.close(); }
});

// #5837 point 1: a seat answering a void ask asks the other seats for k's proposals (GET /batch-reports) only inside the budget the asker
// sends (budgetMs), less LEAD_MARGIN_MS - its answer reaches the asker before the asker's own request to it times out. An ask without the
// field (an older seat) is answered as before: the inner round may take the whole fetch timeout.
test('#5837 a seat answering a void ask keeps its inner proposal ask inside the asker\'s budget', { timeout: 170000 }, async () => {
  const { w, signed, leaderOf, pastCutoff } = await sevenSeats();
  const setTimer = globalThis.setTimeout;
  try {
    const k = Math.floor(testNow() / B) + 6;
    const L = leaderOf(k);
    const [D, asker] = w.nodes.filter((d) => d !== L);
    await pastCutoff(k, B + 20);
    const record = signed(k, [], null);   // no proposals carried, none stored anywhere: D asks the other seats for them
    // the limit the seat sets on each inner ask is read where it sets it, just before it asks: the time its answer took was the machine's too,
    // 317 ms once on a busy runner (kanban #7793)
    const fetcher = D.orderBook.fetcher;
    let inner = 0, lastMs = null, limits = [];
    globalThis.setTimeout = (f, ms, ...a) => { lastMs = ms; return setTimer(f, ms, ...a); };
    D.orderBook.fetcher = (url, opts) => {
      if (!String(url).includes('/batch-reports?')) return fetcher(url, opts);
      inner += 1; limits.push(lastMs);
      return new Promise((_, reject) => opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    };
    const timed = async (extra) => {
      inner = 0; limits = [];
      const ask = { ...asker.orderBook.voidAskFor(w.rid, k, record), record, sigs: [], ...extra };
      const t0 = performance.now();
      const r = await fetch(`http://127.0.0.1:${D.port}/batch-void-ask?round=${toHex(w.rid)}&k=${k}`, { method: 'POST', body: JSON.stringify(ask) });
      const ms = Math.round(performance.now() - t0);
      return { status: r.status, why: (await r.text()).trim().slice(0, 80), ms, inner, limits };
    };
    const short = await timed({ budgetMs: 300 });
    const none = await timed({ budgetMs: 0 });
    const old = await timed({});
    const junk = await timed({ budgetMs: 'soon' });
    console.log('  MEASURED #5837 point 1:', JSON.stringify({ fetchTimeoutMs: D.orderBook.fetchTimeoutMs, short, none, old, junk }));
    for (const r of [short, none, old, junk]) { assert.equal(r.status, 409, JSON.stringify(r)); assert.match(r.why, /not yet/); }
    assert.ok(short.inner > 0, 'with 300 ms of budget the seat no longer asked the other seats at all');
    assert.ok(short.limits.every((ms) => ms > 0 && ms <= 300 - LEAD_MARGIN_MS), `with 300 ms of budget the inner asks may take ${short.limits} ms`);
    assert.ok(short.inner <= D.orderBook.peersFor(w.rid).length, `with 300 ms of budget the seat asked ${short.inner} times: more than once a peer`);
    assert.ok(short.ms < BATCH_FETCH_MS, `the seat answered ${short.ms} ms after a void ask with 300 ms of budget`);
    assert.equal(none.inner, 0, 'with no budget left the seat still asked the other seats');
    assert.ok(old.inner > 0 && old.ms >= BATCH_FETCH_MS - 50, `an ask without budgetMs was not answered as before: ${JSON.stringify(old)}`);
    assert.ok(junk.inner > 0 && junk.ms >= BATCH_FETCH_MS - 50, `an unreadable budgetMs was not ignored: ${JSON.stringify(junk)}`);
  } finally { globalThis.setTimeout = setTimer; await w.close(); }
});
