// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-collusion-entry-2: TWO colluding seats (k's leader L and one more seat C) hold batch k as a free option. L signs set A (3 honest
// seats sign it) and set B (the other 2 honest seats sign it); C signs nothing. k can be neither certified nor void (#3384), the book stops.
// Long after k's cutoff - after the market's entry close, when the outcome is far clearer - C signs A and the pair hands A's certificate on.
// Safe behaviour: a batch is not taken into the book on a certificate completed long after its signing window (maxLagMs) by a late signer.
// RULED #4426 (comment 13041), kanban #4184: on 2.0, version 40, two leader-signed records of one k are proof of the leader's equivocation - the
// honest seats assemble the pair inside the lapse window (the void asks carry each seat's record), k is VOID at every seat holding it, the book
// goes on, and no certificate of k is taken after it. On 1.9 (below 40) accepted as is (release notes).
import { test } from 'node:test';
// a version-40 round on regtest locks to an Arena lock from height 0, which these fixtures do not make: the regtest test switch moves that point
// out of reach, so the round keeps stock LNv2 locks as on 1.9 (arena-lock.js namedClaimHeightOverride) - the rule under test is the cancel/batch one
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

const UPDOWN = testAttestedGame({ name: 'btc-updown-15m-q90c2', outcomes: [...UP_DOWN_OUTCOMES] });
const NETWORK = TEST_DONATION_SET_KEYS_REGTEST.recipients;
const ROUND = { gameId: UPDOWN.registration.gameId, simCoreHash: b32(0), configHash: b32(0), donationSetId: donationSetId(NETWORK), entryCloseMs: 900000n, protocolVersion: 40, marketKind: 'book' };
const B = 500;
const player = (n) => ({ ...LOSER, name: `q90c2-${n}`, key: b32(0xd0 + n), worldSecret: b32(0) });

test('q90-collusion-entry-2: a leader and one colluding seat complete a frozen batch\'s certificate after the market closed, and the honest seats take it', { timeout: 170000 }, async () => {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });   // a version-40 round's federation (as market-kind-1425)
  const w = await lockRound({ port, n: 7, stakeMsat: 10_000n, round: ROUND, endMs: testNow() + 1800000,
    serveOpts: { plugins: [NEXTBLOCK, UPDOWN.registration], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], orderBatchTimer: false } });
  skipTo(Number(w.c.committeeTimeMs) + 100);
  for (const d of w.nodes) d.orderBook.intervalMs = B;
  const rid = toHex(w.rid);
  const base = (d) => `http://127.0.0.1:${d.port}`;
  const untilCutoff = async (k, extra = 20) => { while (testNow() < (k + 1) * B + extra) await wait(5); };
  const leaderOf = (k) => w.nodes.find((d) => d.orderBook.leads(w.rid, k));
  try {
    const R = await lockAndPlay(w, player(1), { noMarks: true, pick: YES, order: { price: 70000n } });
    const S = await lockAndPlay(w, player(2), { noMarks: true, pick: NO, order: { price: 35000n } });
    const k = Math.floor(testNow() / B) + 1;
    await untilCutoff(k);
    const L = leaderOf(k);
    const rest = w.nodes.filter((d) => d !== L);
    const C = rest[5], honestA = rest.slice(0, 3), honestB = rest.slice(3, 5);
    const mk = (orders) => {
      const ids = [...orders].sort();
      const id = bookBatchId({ roundId: w.rid, k: BigInt(k), orderIds: ids });
      // version 40: a batch carries the proposals it was built from (#4361, #4418) - every seat's, naming these orders
      const reports = w.nodes.map((d) => ({ seat: toHex(d.round.pubkey), orders: ids, events: [], signature: toHex(schnorr.sign(proposalDigest(w.rid, k, ids, []), d.round.identity.secret)) }));
      return { id, record: { k: String(k), orders: ids, cancels: [], sells: [], reports, leader: toHex(L.round.pubkey), leaderSig: toHex(schnorr.sign(id, L.round.identity.secret)) } };
    };
    const A = mk([toHex(R.eid), toHex(S.eid)]);
    const Bs = mk([toHex(R.eid)]);
    const sigsA = [];
    for (const d of [L, ...honestA]) { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(A.record) }); const t = await r.text(); assert.equal(r.status, 201, t); const j = JSON.parse(t); sigsA.push({ seat: j.seat, signature: j.signature }); }
    for (const d of honestB) { const r = await fetch(`${base(d)}/batch?round=${rid}`, { method: 'POST', body: JSON.stringify(Bs.record) }); assert.equal(r.status, 201, await r.text()); }
    // C (colluding) keeps itself out of k: since #4356 a bare void ask is refused and a seat holding the record signs it late, so the colluder
    // simply answers no void ask of k (it neither signs nor declines)
    await untilCutoff(k + 1);
    { const real = C.orderBook.voidAsk.bind(C.orderBook); C.orderBook.voidAsk = (r, kk, a) => (Number(kk) === k ? { ok: false, status: 409, why: 'the colluder answers nothing of k' } : real(r, kk, a)); }
    // the honest later leaders try, and k stays pending
    for (let j = 1; j <= 3; j++) { const next = leaderOf(k + j); await untilCutoff(k + j); if (next !== L && next !== C) await next.orderBook.lead(w.rid, k + j); }
    const frozen = w.nodes.filter((d) => d !== L && d !== C).map((d) => d.orderBook.batchState(w.rid, k));
    // RULED #4426: the honest leaders' void asks carry each seat's record of k - the A-signers and the B-signers assemble the pair and void k
    assert.ok(frozen.every((x) => x === 'VOID'), `k is void by the leader's proof at every honest seat before the close: ${frozen}`);
    // past the market's entry close (the outcome all but known), C adds its signature to A and the certificate goes to every honest seat
    skipTo(Number(w.c.entryCloseMs) + 5 * B);
    const cert = { record: A.record, sigs: [...sigsA, { seat: toHex(C.round.pubkey), signature: toHex(schnorr.sign(A.id, C.round.identity.secret)) }] };
    const took = [];
    for (const d of [...honestA, ...honestB]) { const r = await fetch(`${base(d)}/batch-certificate?round=${rid}`, { method: 'POST', body: JSON.stringify(cert) }); took.push(`${r.status} ${(await r.text()).slice(0, 80)}`); }
    const after = [...honestA, ...honestB].map((d) => d.orderBook.batchState(w.rid, k));
    console.log('  MEASURED:', JSON.stringify({ frozen, lateMs: testNow() - (k + 1) * B, entryCloseMs: String(w.c.entryCloseMs), took, after }, null, 1));
    assert.ok(took.every((t) => Number(t.slice(0, 3)) >= 400), `the after-close certificate of A is refused at all five: ${took.join(' | ')}`);
    assert.ok(after.every((s) => s !== 'CERTIFIED'), `a certificate completed ${testNow() - (k + 1) * B} ms after batch k's cutoff, after the market closed, was taken: ${after.join(',')}`);
  } finally { await w.close(); }
});
