// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4807 (wf20 d2-pat-settle-1): WAY AROUND THE #4311 FIX. An honest version-40 seat signs an UNREACHABLE word for a donation recipient it DID reach
// whenever the PROPOSER's row does not stand (a garbage invoice, a wrong expiration, a bad LUD-21 verify): check() attaches wordTail to every
// "donation recipient does not answer here" refusal, including the ones that are only about the proposer's own bytes. One seat collects f + 1
// such words by sending a broken plan, then posts the all-held plan with them: every seat takes it, the reachable recipient's send goes HELD.
// Safe behaviour: a seat that got a usable invoice from the recipient signs no UNREACHABLE word for it.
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

test('kanban #4807 (wf20 d2-pat-settle-1): a seat that reaches the recipient signs no UNREACHABLE word on a proposer\'s broken invoice row', async () => {
  const honest = setup({ me: SEATS[2] });   // an honest seat: the recipient answers it
  const good = await honestPlan(honest.w);
  // the hostile proposer (SEATS[1]) sends the recipient's real invoice with a broken expiration and a broken LUD-21 verify
  const broken = [{ ...good[0], expiration: String(HEIGHT + 99999), verify: 'https://pay.example/verify/' + '00'.repeat(32) }];
  const r = await honest.w.check(rid, honest.base, broken, { from: FROM });
  assert.equal(r.ok, false);
  const said = wordsInRefusals([r.why]);
  console.log('  MEASURED refusal:', r.why.slice(0, 220), '| words:', said.words.length);
  // the end-to-end effect: the proposer's own word + the harvested word are f + 1 = 2, and a seat that keeps the honest plan takes the all-held one
  const victim = setup({ me: SEATS[0] });
  assert.ok((await victim.w.check(rid, victim.base, await honestPlan(victim.w), { from: FROM })).ok);
  const taken = said.words.length ? await victim.w.check(rid, victim.base, heldPlan({ unreachable: [word(SEATS[1]), said.words[0]] }), { from: FROM }) : { ok: false };
  console.log('  MEASURED held plan taken by a seat that reaches the recipient:', taken.ok, '| kept invoice:', JSON.stringify(victim.rows.map((x) => x.invoice ? 'invoice' : 'HELD')));
  assert.equal(said.words.length, 0, 'an honest seat that reached the recipient signed an UNREACHABLE word for it (harvested by the proposer)');
  assert.equal(taken.ok, false, 'a reachable recipient\'s send went HELD on a harvested word');
});
