// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 sm1-settle-43 (state-machine audit, find-only): A KEPT VERSION-40 HELD DONATION ROW LOSES ITS UNREACHABLE WORDS ON A RESTART.
//
// #4311 (ruling #4448 (b)): a version-40 held donation row stands at a seat only with f + 1 seats' signed UNREACHABLE words beside it. The
// row itself is persisted (putSendPlan, winnings_sends); the words that made it stand live only in WinningsSend.heldWords - memory. After the
// proposer restarts, propose() and keptPlan() (GET /settle-sends) hand out the SAME kept plan without its words, and every seat that has not
// kept it yet refuses it ("carries UNREACHABLE words of 0 seat(s)"). The proposer cannot drop and re-plan it with the old words either: the
// seats that already took it answer yes and hand back no word, and the words are not on disk anywhere. A plan short of its threshold when the
// proposer restarted (a release roll restarts every seat) stays short: the walk-away's settlement never forms and its locks run out.
// Here: three seats, 2 of 3, f + 1 = 2. The proposer (S1) cannot reach the recipient; S2's word and its own make the held row stand, and
// S3 - which reaches the recipient - takes it. The proposer restarts (a new WinningsSend over the same rows): S3' (a seat that has not kept
// it, the same position as S3 before) is handed the kept plan and must take it as S3 did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { WinningsSend, signUnreachableWord } from '../src/winnings-send.js';
import { testInvoice } from './bolt11-fixture.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';

const GW = { url: 'http://gw-a.example/', live: true, lightningPublicKey: '02' + 'a1'.repeat(32), modulePublicKey: '02' + 'c3'.repeat(32),
  sendFeeDefault: { baseMsat: 0n, ppm: 0n }, expirationDeltaDefault: 144, expirationDeltaMinimum: 10 };
const HEIGHT = 1000;
const ADDRESS = 'devs@pay.example';
const METADATA = JSON.stringify([['text/plain', 'Donation to the developers'], ['text/identifier', ADDRESS]]);
const PAYOUT = 100000n;
const rid = new Uint8Array(32).fill(7);
const sendId = new Uint8Array(32).fill(9);
const seat = (n) => { const secret = new Uint8Array(32).fill(n); return { secret, pubkey: schnorr.getPublicKey(secret) }; };
const SEATS = [seat(1), seat(2), seat(3)];   // 2 of 3: f + 1 = 2
const word = (s) => signUnreachableWord({ roundId: rid, entryId: sendId, address: ADDRESS, at: 1, ...s });

// one seat's WinningsSend; `rows` is its store (kept across a restart: winnings_sends is on disk)
function seatOf({ me, reach, rows = [], words = new Map() }) {
  let n = 0;
  const invoices = new Map();
  const lnurlFetch = async (url) => {
    if (!reach) throw new Error('connect ECONNREFUSED');
    if (url.includes('/.well-known/lnurlp/')) return new Response(JSON.stringify({ tag: 'payRequest', callback: 'https://pay.example/cb/devs', metadata: METADATA, minSendable: 1000, maxSendable: 1e10 }));
    if (url.includes('/verify/')) { const h = url.split('/verify/')[1]; return new Response(JSON.stringify({ status: 'OK', settled: false, preimage: null, pr: invoices.get(h) })); }
    const amount = BigInt(new URL(url).searchParams.get('amount'));
    const hash = sha256(new TextEncoder().encode(`honest-${toHex(me.pubkey).slice(0, 4)}-${n++}`));
    const pr = testInvoice({ amountMsat: amount, paymentHash: hash, descriptionHash: sha256(new TextEncoder().encode(METADATA)) });
    invoices.set(toHex(hash), pr);
    return new Response(JSON.stringify({ pr, routes: [], verify: `https://pay.example/verify/${toHex(hash)}` }));
  };
  const round = {
    identity: { secret: me.secret }, pubkey: me.pubkey,
    get: () => null, lockSettlement: () => null, rowOf: () => null,
    sendAttemptsOf: () => rows, sendPlansOf: () => rows,
    // as round.js putSendPlan: the row's columns - the words are not one of them
    putSendPlan: (r) => { const i = rows.findIndex((x) => toHex(x.entryId) === toHex(r.entryId) && x.attempt === r.attempt); if (i >= 0) rows.splice(i, 1); const { unreachable, ...rest } = r; void unreachable; rows.push({ state: 'PLANNED', ...rest }); },
    dropPlannedSends: () => { const k = rows.length; rows.length = 0; return k; },
    // kanban #4469: as round.js putHeldWords / heldWordsOf (held_send_words, on disk beside the row)
    putHeldWords: (rid0, e, w) => { if (Array.isArray(w) && w.length) words.set(toHex(e), w); else words.delete(toHex(e)); },
    heldWordsOf: (rid0, e) => words.get(toHex(e)) || null,
  };
  const port = { gateways: async () => ({ gateways: [GW], height: HEIGHT }), fees: async () => ({ ppm: 0n, baseMsat: 0n }) };
  const w = new WinningsSend({ round, port, network: 'regtest', lnurlFetch, localHosts: ['pay.example'], versionOf: () => TWO_ZERO_VERSION, peersFor: () => [],
    fetcher: async () => new Response('', { status: 500 }), committeeOf: () => ({ seats: SEATS.map((s) => toHex(s.pubkey)), fPlusOne: 2 }) });
  return { w, rows, words };
}
const base = { plan: { payouts: [{ kind: 'donation', donation: { id: sendId, lnurl: ADDRESS }, msat: PAYOUT, owedMsat: PAYOUT, pubkey: sendId }] }, entryOf: new Map() };
// the plan as it goes over the wire (sendPlanToJson's fields that check() reads)
const wire = (rows) => rows.map((r) => ({ entry: toHex(r.entryId), attempt: r.attempt, address: r.address, invoice: r.invoice, paymentHash: r.paymentHash,
  invoiceMsat: String(r.invoiceMsat), payoutMsat: String(r.payoutMsat), owedMsat: String(r.owedMsat), gatewayUrl: r.gatewayUrl, gatewayPk: r.gatewayPk,
  expiration: String(r.expiration), ...(r.unreachable ? { unreachable: r.unreachable } : {}) }));
const FROM = toHex(SEATS[0].pubkey);

test('sm1-settle-43: the proposer\'s kept held row is handed out with the f + 1 words it stood on after the proposer restarts', async () => {
  const s1 = seatOf({ me: SEATS[0], reach: false });
  const planned = await s1.w.propose(rid, base, { words: new Map([[toHex(sendId), [word(SEATS[1])]]]) });
  assert.ok(planned.ok, planned.why);
  assert.equal(planned.rows[0].invoice, '', 'held');
  assert.equal(planned.rows[0].unreachable.length, 2, 'on S2\'s word and its own: f + 1');
  const s3 = seatOf({ me: SEATS[2], reach: true });
  const before = await s3.w.check(rid, base, wire(planned.rows), { from: FROM });
  assert.ok(before.ok, `S3 takes the held plan before the restart: ${before.why}`);
  // THE PROPOSER RESTARTS: its store (the kept row) is read again by a new WinningsSend
  const again = seatOf({ me: SEATS[0], reach: false, rows: s1.rows, words: s1.words });
  const handed = await again.w.propose(rid, base);
  const served = again.w.keptPlan(rid);
  const s3b = seatOf({ me: SEATS[2], reach: true });
  const after = await s3b.w.check(rid, base, wire(handed.rows), { from: FROM });
  console.log('  FACTS:', JSON.stringify({ keptRows: s1.rows.length, wordsBefore: planned.rows[0].unreachable.length, wordsAfterPropose: (handed.rows[0].unreachable || []).length,
    wordsAfterKeptPlan: (served[0] && served[0].unreachable || []).length, s3Before: before.ok, s3After: after.ok ? 'ok' : after.why.slice(0, 200) }));
  assert.equal((handed.rows[0].unreachable || []).length, 2, 'the kept held row is handed out with no UNREACHABLE words after the restart');
  assert.ok(after.ok, `the same kept plan is refused after the proposer's restart: ${after.why}`);
});

test('sm1-settle-43 (#4469): round.js keeps a held row\'s words on disk and drops them with null', async () => {
  const { Round } = await import('../src/round.js');
  const { openStore } = await import('../src/store.js');
  const db = openStore(':memory:');
  const r1 = new Round(db, () => 1);
  r1.putHeldWords(rid, sendId, [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(new Round(db, () => 1).heldWordsOf(rid, sendId), [{ a: 1 }, { b: 2 }]);
  r1.putHeldWords(rid, sendId, null);
  assert.equal(r1.heldWordsOf(rid, sendId), null);
});
