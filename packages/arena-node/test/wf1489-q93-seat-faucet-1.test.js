// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 q93-seat-faucet-1 (audit #4138, kanban #4311): ONE SEAT OF THE ROUND TURNED EVERY REACHABLE DONATION SEND INTO A HELD ONE.
// WinningsSend.check took a held donation row on any seat's signature, checking only its amount, and #1782's order (held sorts lowest)
// let that plan replace the honest invoice plan: every donation share went into a pre-expired contract under the committee key.
// RULED #4448 (comment 13486): (b) with f + 1 for version-40 rounds - a held donation row needs signed UNREACHABLE words from f + 1 distinct
// seats of the committee; with them it is taken even by a seat that reaches the recipient (no stall), without them it is refused. (c) below 40.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { WinningsSend, signUnreachableWord, wordsInRefusals } from '../src/winnings-send.js';
import { planTakenId } from '../src/plan-taken.js';
import { testInvoice } from './bolt11-fixture.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { sendableInvoiceMsat } from '../../arena-protocol/src/winnings-send.js';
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
const SEATS = [seat(1), seat(2), seat(3)];   // 2 of 3: f + 1 = 3 - 2 + 1 = 2
const word = (s, address = ADDRESS) => signUnreachableWord({ roundId: rid, entryId: sendId, address, at: 1, ...s });

function setup({ version = TWO_ZERO_VERSION, me = SEATS[0], reach = true } = {}) {
  const answers = { reach };
  const invoices = new Map(); let n = 0;
  const lnurlFetch = async (url) => {
    if (!answers.reach) throw new Error('connect ECONNREFUSED');
    if (url.includes('/.well-known/lnurlp/')) return new Response(JSON.stringify({ tag: 'payRequest', callback: 'https://pay.example/cb/devs', metadata: METADATA, minSendable: 1000, maxSendable: 1e10 }));
    if (url.includes('/verify/')) { const h = url.split('/verify/')[1]; return new Response(JSON.stringify({ status: 'OK', settled: false, preimage: null, pr: invoices.get(h) })); }
    const amount = BigInt(new URL(url).searchParams.get('amount'));
    const hash = sha256(new TextEncoder().encode(`honest-${n++}`));
    const pr = testInvoice({ amountMsat: amount, paymentHash: hash, descriptionHash: sha256(new TextEncoder().encode(METADATA)) });
    invoices.set(toHex(hash), pr);
    return new Response(JSON.stringify({ pr, routes: [], verify: `https://pay.example/verify/${toHex(hash)}` }));
  };
  const rows = [];
  const round = {
    identity: { secret: me.secret }, pubkey: me.pubkey,
    get: () => null, lockSettlement: () => null, rowOf: () => null,
    sendAttemptsOf: () => rows, sendPlansOf: () => rows,
    putSendPlan: (r) => { const i = rows.findIndex((x) => toHex(x.entryId) === toHex(r.entryId) && x.attempt === r.attempt); if (i >= 0) rows.splice(i, 1); const { unreachable, ...rest } = r; rows.push({ state: 'PLANNED', ...rest }); },
    dropPlannedSends: () => { const k = rows.length; rows.length = 0; return k; },
  };
  const port = { gateways: async () => ({ gateways: [GW], height: HEIGHT }), fees: async () => ({ ppm: 0n, baseMsat: 0n }) };
  const w = new WinningsSend({ round, port, network: 'regtest', lnurlFetch, localHosts: ['pay.example'], versionOf: () => version, peersFor: () => [],
    fetcher: async () => new Response('', { status: 500 }), committeeOf: () => ({ seats: SEATS.map((s) => toHex(s.pubkey)), fPlusOne: 2 }) });
  const base = { plan: { payouts: [{ kind: 'donation', donation: { id: sendId, lnurl: ADDRESS }, msat: PAYOUT, owedMsat: PAYOUT, pubkey: sendId }] }, entryOf: new Map() };
  return { w, base, rows, answers };
}
const heldPlan = (extra = {}) => [{ entry: toHex(sendId), attempt: 0, address: ADDRESS, invoice: '', paymentHash: '', invoiceMsat: '0', payoutMsat: String(PAYOUT),
  owedMsat: String(PAYOUT), gatewayUrl: '', gatewayPk: '', expiration: '0', ...extra }];
const honestPlan = async (w) => {
  const inv = await w.invoiceFor(ADDRESS, sendableInvoiceMsat(PAYOUT, GW.sendFeeDefault), { proof: true });
  return [{ entry: toHex(sendId), attempt: 0, address: ADDRESS, invoice: inv.invoice, paymentHash: inv.paymentHash, gatewayUrl: GW.url, gatewayPk: GW.modulePublicKey,
    expiration: String(HEIGHT + GW.expirationDeltaDefault), verify: inv.verify }];
};
const FROM = toHex(SEATS[1].pubkey);

test('q93-seat-faucet-1 / #4311 version 40: one seat\'s all-held plan without words does not replace a reachable recipient\'s invoice plan', async () => {
  const { w, base, rows } = setup();
  const first = await w.check(rid, base, await honestPlan(w), { from: FROM });
  assert.ok(first.ok, first.why);
  const bare = await w.check(rid, base, heldPlan(), { from: FROM });
  const oneWord = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1])] }), { from: FROM });
  const twice = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1]), word(SEATS[1])] }), { from: FROM });
  const stranger = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1]), word(seat(9))] }), { from: FROM });
  const otherAddress = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1]), word(SEATS[2], 'x@pay.example')] }), { from: FROM });
  console.log('  MEASURED #4311:', JSON.stringify({ bare: bare.why, oneWord: oneWord.ok, twice: twice.ok, stranger: stranger.ok, otherAddress: otherAddress.ok, kept: rows.map((r) => r.paymentHash.slice(0, 8)) }));
  for (const x of [bare, oneWord, twice, stranger, otherAddress]) assert.equal(x.ok, false, 'a held row short of f + 1 standing words was taken');
  assert.match(bare.why, /UNREACHABLE words of 0 seat\(s\).*2 are needed/);
  const said = wordsInRefusals([bare.why]);
  assert.equal(said.invoices.length, 1, 'a seat that reaches the recipient hands back the invoice it got');
  assert.ok(rows.length === 1 && rows[0].invoice, 'the honest invoice plan is still kept');
});

test('q93-seat-faucet-1 / #4311 version 40: f + 1 seats could not reach it - the held plan is taken by a seat that reaches it, and it keeps the plan id', async () => {
  const { w, base, rows } = setup();
  assert.ok((await w.check(rid, base, await honestPlan(w), { from: FROM })).ok);
  const plan = heldPlan({ unreachable: [word(SEATS[1]), word(SEATS[2])] });
  const got = await w.check(rid, base, plan, { from: FROM });
  assert.ok(got.ok, got.why);
  assert.ok(rows.length === 1 && !rows[0].invoice, 'the held row replaced the invoice plan');
  const handed = w.keptPlan(rid);
  assert.equal(handed[0].unreachable.length, 2, 'the kept plan is handed out with its words');
  assert.equal(toHex(planTakenId({ roundId: rid, rows: plan })), toHex(planTakenId({ roundId: rid, rows: heldPlan() })), 'the words are not in the plan id');
});

test('q93-seat-faucet-1 / #4311 version 40: a seat that cannot reach the recipient answers a short held row with its own word', async () => {
  const { w, base } = setup({ reach: false, me: SEATS[2] });
  const r = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1])] }), { from: FROM });
  assert.equal(r.ok, false);
  const said = wordsInRefusals([r.why]);
  assert.equal(said.words.length, 1, r.why);
  assert.equal(said.words[0].node, toHex(SEATS[2].pubkey));
  const now = await w.check(rid, base, heldPlan({ unreachable: [word(SEATS[1]), said.words[0]] }), { from: FROM });
  assert.ok(now.ok, now.why);
});

test('q93-seat-faucet-1 / #4311 version 40: the proposer that cannot reach the recipient holds it only on f + 1 words, else plans a peer\'s invoice', async () => {
  const lone = setup({ reach: false });
  const p1 = await lone.w.propose(rid, lone.base);
  assert.ok(p1.ok, p1.why);
  assert.equal(p1.rows[0].invoice, '');
  assert.equal(p1.rows[0].unreachable.length, 1, 'held with its own word only - short of f + 1, the seats answer it');
  // a peer that reaches it handed back its invoice: planned on that
  const peer = setup();
  const inv = await peer.w.invoiceFor(ADDRESS, sendableInvoiceMsat(PAYOUT, GW.sendFeeDefault), { proof: true });
  lone.rows.length = 0;
  const p2 = await lone.w.propose(rid, lone.base, { invoices: new Map([[toHex(sendId), { entry: toHex(sendId), invoice: inv.invoice, verify: inv.verify }]]) });
  assert.equal(p2.rows[0].invoice, inv.invoice);
  assert.equal(p2.rows[0].paymentHash, inv.paymentHash);
  assert.ok((await peer.w.check(rid, peer.base, p2.rows.map((r) => ({ entry: toHex(r.entryId), attempt: 0, address: r.address, invoice: r.invoice, paymentHash: r.paymentHash,
    gatewayUrl: r.gatewayUrl, gatewayPk: r.gatewayPk, expiration: String(r.expiration), verify: r.verify })), { from: FROM })).ok, 'the peer takes its own invoice planned');
  // one more seat's word: f + 1, held
  lone.rows.length = 0;
  const p3 = await lone.w.propose(rid, lone.base, { words: new Map([[toHex(sendId), [word(SEATS[2])]]]) });
  assert.equal(p3.rows[0].invoice, '');
  assert.equal(p3.rows[0].unreachable.length, 2);
});

test('q93-seat-faucet-1 / #4311 below version 40: a held row is taken as before (ruling #4448 (c), release notes)', async () => {
  const { w, base } = setup({ version: TWO_ZERO_VERSION - 1 });
  assert.ok((await w.check(rid, base, await honestPlan(w), { from: FROM })).ok);
  const got = await w.check(rid, base, heldPlan(), { from: FROM });
  assert.ok(got.ok, got.why);
});
