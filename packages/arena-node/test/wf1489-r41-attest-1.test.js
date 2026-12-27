// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 r41-attest-1: ONE seat - the leader L of batch k, nobody colluding - splits the honest seats on k with the version-40 leader proof
// (#4184 / ruling #4426). L signs set A, four honest seats sign it in time, L holds A's certificate (L + 4 = 5 of 7). L hands the certificate
// to two honest seats only (CERTIFIED there) and, at the same moment, signs a second set B of k and posts the pair {A, B} (POST /batch-void
// { k, proof }) to the other four honest seats: they go VOID by proof and from then on refuse A's certificate, while the two CERTIFIED seats
// keep it when the pair reaches them (voidByLeaderProof: "a k already CERTIFIED here keeps its certificate"). Two books, neither side able
// to reach the 5-of-7 settlement threshold without L - the #3058 split again, by one seat.
// Safe behaviour: after the leader's certificate and pair have spread, every honest seat holds batch k in the same state.
// RULED 16238 (kanban #5395, replaces points 3 and 4 of #4426): a valid certificate of k wins everywhere - 2 CERTIFIED + 4 VOID-by-proof
// converge to 6 CERTIFIED, the VOID seats answer the certificate 200 (never 409) and book k again; the four honest signers assemble the
// certificate without the leader (every signer sends its signature to every seat); a proof with no certificate by G voids k and a
// certificate after G changes nothing; the leader's two sets are kept as the offence proof in every case.
import { test } from 'node:test';
process.env.ARENA_DONATION_NETWORK ||= 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT ||= '999999999';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { proposalDigest } from '../src/order-batch.js';
import { b32, LOSER, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { testAttestedGame } from './plugins/sign.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { bookBatchId, YES, NO } from '../../arena-protocol/src/order-book.js';
import { UP_DOWN_OUTCOMES } from '../../arena-protocol/src/up-down.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { GATHER_DEADLINE_MS } from '../src/settlement.js';

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-r41a1', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500;
const player = (n) => ({ ...LOSER, name: `r41a1-${n}`, key: b32(0xe0 + n), worldSecret: b32(0) });

const setup = async ({ gossip }) => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  const w = await lockRound({ port, n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) { d.orderBook.intervalMs = B; d.orderBook.gossipSignatures = gossip; }
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  const post = async (d, path, body) => { const r = await fetch(`${base(d)}${path}?round=${rid}`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, text: await r.text() }; };
  // batch k: L's set A of two crossing orders, signed in time by L and four honest seats; B, a second leader-signed set of k
  const batch = async (n) => {
    const R = await lockAndPlay(w, player(n), { noMarks: true, pick: YES, order: { price: 70000n } });
    const S = await lockAndPlay(w, player(n + 1), { noMarks: true, pick: NO, order: { price: 35000n } });
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const L = leaderOf(k);
    const honest = w.nodes.filter((d) => d !== L);
    const mk = (orders) => {
      const ids = [...orders].sort();
      const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
      const reports = w.nodes.map((d) => ({ seat: toHex(d.round.pubkey), orders: ids, events: [], signature: toHex(schnorr.sign(proposalDigest(w.rid, k, ids, []), d.round.identity.secret)) }));
      return { id, record: { k: String(k), orders: ids, cancels: [], sells: [], reports, leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) } };
    };
    return { k, L, honest, signers: honest.slice(0, 4), absent: honest.slice(4), A: mk([toHex(R.eid), toHex(S.eid)]), Bs: mk([toHex(R.eid)]) };
  };
  const sign = async (L, signers, A) => {
    const sigs = [];
    for (const d of [L, ...signers]) { const r = await post(d, '/batch', A.record); assert.equal(r.status, 201, r.text); const j = JSON.parse(r.text); sigs.push({ seat: j.seat, signature: j.signature }); }
    return { record: A.record, sigs };
  };
  const tallyOf = (ds, k) => { const states = ds.map((d) => d.orderBook.batchState(w.rid, k)); return { states, tally: states.reduce((t, s) => ({ ...t, [s]: (t[s] || 0) + 1 }), {}) }; };
  const books = (ds) => ds.map((d) => JSON.stringify(d.orderBook.certificates(w.rid).map((c) => `${c.k}:${c.record.orders.join(',')}`)));
  return { w, post, batch, sign, tallyOf, books, leaderOf, untilCutoff };
};

test('r41-attest-1: the certificate wins - 2 CERTIFIED + 4 VOID by the leader proof converge to 6 CERTIFIED (RULED 16238)', { timeout: 170000 }, async () => {
  const t = await setup({ gossip: false });
  try {
    const { k, L, honest, signers, absent, A, Bs } = await t.batch(1);
    const cert = await t.sign(L, signers, A);
    const certTo = signers.slice(0, 2), proofTo = [...signers.slice(2), ...absent];
    const certAnswers = [], proofAnswers = [], spread = [];
    for (const d of certTo) { const r = await t.post(d, '/batch-certificate', cert); certAnswers.push(r.status); }
    for (const d of proofTo) { const r = await t.post(d, '/batch-void', { k: String(k), proof: [A.record, Bs.record] }); proofAnswers.push(r.status); }
    const split = t.tallyOf(honest, k);
    // everything spreads: the certificate and the pair reach every honest seat
    for (const d of honest) {
      const a = await t.post(d, '/batch-certificate', cert);
      const b = await t.post(d, '/batch-void', { k: String(k), proof: [A.record, Bs.record] });
      spread.push(`${a.status}/${b.status}`);
      assert.ok(a.status === 200 || a.status === 201, `a valid certificate is answered 200/201, never ${a.status}: ${a.text}`);
    }
    for (let j = 1; j <= 3; j++) { const next = t.leaderOf(k + j); await t.untilCutoff(k + j); if (next !== L) await next.orderBook.lead(t.w.rid, k + j).catch(() => null); }
    const after = t.tallyOf(honest, k);
    const evidence = honest.map((d) => d.orderBook.leaderEquivocated(t.w.rid, k));
    const books = t.books(honest);
    console.log('  MEASURED:', JSON.stringify({ k, certAnswers, proofAnswers, split: split.tally, spread, after: after.tally, evidence }, null, 1));
    assert.deepEqual(split.tally, { CERTIFIED: 2, VOID: 4 });
    assert.deepEqual(after.tally, { CERTIFIED: 6 }, 'every honest seat holds k CERTIFIED');
    assert.equal(new Set(books).size, 1, 'one book at every honest seat');
    assert.ok(books[0].includes(`"${k}:`), 'k is in the book');
    assert.ok(evidence.every(Boolean), 'the leader\'s two sets are kept as the offence proof at every honest seat');
  } finally { await t.w.close(); }
});

test('r41-attest-1: the leader withholds the certificate - the four honest signers assemble and spread it; a proof-only k is VOID from G and a later certificate changes nothing', { timeout: 170000 }, async () => {
  const t = await setup({ gossip: true });
  try {
    // (1) k: L never hands out A's certificate and posts its pair to every honest seat; the signers' signatures reach every seat
    const one = await t.batch(1);
    await t.sign(one.L, one.signers, one.A);
    let st = null;
    for (let i = 0; i < 200; i++) { st = t.tallyOf(one.honest, one.k); if (st.tally.CERTIFIED === 6) break; await wait(10); }
    const proofAnswers = [];
    for (const d of one.honest) { const r = await t.post(d, '/batch-void', { k: String(one.k), proof: [one.A.record, one.Bs.record] }); proofAnswers.push(r.status); }
    const after1 = t.tallyOf(one.honest, one.k);
    const evidence1 = one.honest.map((d) => d.orderBook.leaderEquivocated(t.w.rid, one.k));
    console.log('  MEASURED (withheld):', JSON.stringify({ k: one.k, assembled: st.tally, proofAnswers, after: after1.tally, evidence: evidence1 }));
    assert.deepEqual(after1.tally, { CERTIFIED: 6 }, 'the four honest signers assemble k\'s certificate without the leader');
    assert.ok(proofAnswers.every((s) => s === 200), `a proof at a certified seat is kept as evidence: ${proofAnswers}`);
    assert.ok(evidence1.every(Boolean));
    // (2) k2: the leader keeps the certificate (signatures not sent on), the pair at every honest seat - VOID; after G A's certificate changes nothing
    for (const d of t.w.nodes) d.orderBook.gossipSignatures = false;
    const two = await t.batch(3);
    const cert = await t.sign(two.L, two.signers, two.A);
    assert.equal((await t.post(two.L, '/batch-certificate', cert)).status, 201);
    for (const d of two.honest) await t.post(d, '/batch-void', { k: String(two.k), proof: [two.A.record, two.Bs.record] });
    const before = t.tallyOf(two.honest, two.k);
    skipTo(Number(windowsOf(t.w.c).finalAfterMs + GATHER_DEADLINE_MS) + 1000);
    const late = [];
    for (const d of two.honest) { const r = await t.post(d, '/batch-certificate', cert); late.push(r.status); }
    // nor does an order of k come in after G at a seat that lacks it, however the certificate reaches it; before G it does (#5395)
    const X = two.honest[5], order = two.A.record.orders[1], entryOf = X.round.entry.bind(X.round), nowOf = X.orderBook.now;
    let lacks = true, replays = 0;
    X.orderBook.peersFor = () => [`http://127.0.0.1:${two.L.port}`];   // the one seat that holds the certificate: a read ends once a threshold answered
    X.round.entry = (id) => (lacks && toHex(id) === order ? null : entryOf(id));
    X.orderBook.replayOrder = async () => { replays += 1; lacks = false; return { ok: true }; };
    await X.orderBook.sync(t.w.rid, { force: true });
    const signed = JSON.parse((await t.post(two.honest[4], '/batch-signature', { record: two.A.record, sigs: cert.sigs.slice(1) })).text);
    const after2 = t.tallyOf(two.honest, two.k);
    const evidence2 = two.honest.map((d) => d.orderBook.leaderEquivocated(t.w.rid, two.k));
    console.log('  MEASURED (past G):', JSON.stringify({ k: two.k, before: before.tally, late, after: after2.tally, evidence: evidence2 }));
    assert.deepEqual(before.tally, { VOID: 6 }, 'a proof with no certificate voids k everywhere');
    assert.deepEqual(after2.tally, { VOID: 6 }, 'a certificate after G changes nothing');
    assert.equal(replays, 0, 'no order of a batch void for good is fetched');
    assert.equal(signed.certified, false, 'the signature door does not call a void batch certified');
    // the same read a moment before G fetches the order: the path runs, and only G stops it
    X.orderBook.now = () => Number(windowsOf(t.w.c).finalAfterMs + GATHER_DEADLINE_MS) - 1000;
    await X.orderBook.sync(t.w.rid, { force: true });
    X.orderBook.now = nowOf;
    assert.equal(replays, 1, 'before G the order is fetched');
    assert.ok(late.every((s) => s === 200), `a VOID-by-proof seat answers a valid certificate 200, never 409: ${late}`);
    assert.ok(evidence2.every(Boolean));
  } finally { await t.w.close(); }
});
