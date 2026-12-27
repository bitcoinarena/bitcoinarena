// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 sm1 federation-31 (state audit, release 2026.2.0): A PAYOUT HELD FOR WANT OF A SEATED GATEWAY CAN NEVER LEAVE HELD.
//
// Send state machine of one payout (winnings-send.js): attempt n SENDING -> (gateway did not pay, contract refunded) -> re-send n+1 through
// nextGateway() -> ... ; nextGateway() null -> HELD ("it waits").
// Ruling #4359 point 5: "NO SEATED GATEWAY LEFT for a payout: it is HELD ... until a new epoch seats one". Before #4330, kanban #2094 had fixed
// the same dead end for the listed gateways: once every live gateway failed an entry once, the one whose last attempt is oldest is taken again.
//
// On the head, seatedFor() always reads the seating of the epoch of the round's CENSUS height (fixed for the round's whole life), and
// failedSeats() counts every seat any attempt ever used. A payout whose seated gateways (two on a paying round) each failed once - a gateway out of
// liquidity, as on live #3226/#4015 - is HELD, and no later epoch, no gateway that pays again, ever moves it: the refunded contract sits under the
// committee key for good. server.js also drops the seating of an epoch older than tip-epoch - 6 (seatedGateways / gateway_seatings), so a held
// donation share whose recipient answers a week later finds no seated gateway at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { GATEWAY_EPOCH_BLOCKS } from '../../arena-protocol/src/gateway-seats.js';
import { WinningsSend } from '../src/winnings-send.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { testInvoice } from './bolt11-fixture.js';

const pk = (b) => toHex(secp256k1.getPublicKey(new Uint8Array(32).fill(b), true));
const node = (b) => toHex(secp256k1.getPublicKey(new Uint8Array(32).fill(b), true).slice(1));
const gw = (url, k, m) => ({ url, live: true, lightningPublicKey: pk(k), modulePublicKey: pk(m),
  sendFeeDefault: { baseMsat: 2000n, ppm: 800n }, expirationDeltaDefault: 144, expirationDeltaMinimum: 72 });
const A = gw('https://gw-a.example', 0x11, 0x21), B = gw('https://gw-b.example', 0x12, 0x22), C = gw('https://gw-c.example', 0x13, 0x23);
const seat = (b, g) => ({ node: node(b), url: g.url, lightningPublicKey: g.lightningPublicKey });
const SA = seat(0x41, A), SB = seat(0x42, B), SC = seat(0x43, C);
const ENTRY = 'cd'.repeat(32);
const CENSUS = 900000;
const CENSUS_EPOCH = Math.floor(CENSUS / GATEWAY_EPOCH_BLOCKS) - 1;

// the real WinningsSend over a judged round (regtest, census 900000) - the harness of wf1489-n90-federation-settle-1
function sender(byEpoch) {
  const asked = [], attempts = [];
  const w = Object.create(WinningsSend.prototype);
  Object.assign(w, { round: { sendAttemptsOf: () => attempts },
    roundContractOf: () => ({ networkId: NETWORK_ID_REGTEST, federationId: TEST_FEDERATION_ID, censusHeight: CENSUS }),
    seatedGatewaysOf: (fid, ep) => { asked.push(ep); return byEpoch(ep); } });
  return { w, asked, attempts };
}

test('sm1-federation-31: both seated gateways failed a payout once; a new epoch seats a gateway (or seats them again) - the re-send must have one, not HELD for good', () => {
  // epoch of the census: gateways A and B seated; every later epoch: A, B and a new gateway C (ruling #4359 5: "until a new epoch seats one")
  const { w, asked, attempts } = sender((ep) => (ep === CENSUS_EPOCH ? [SA, SB] : ep > CENSUS_EPOCH ? [SA, SB, SC] : null));
  const listed = [A, B, C];
  const first = w.nextGateway(new Uint8Array(32), ENTRY, listed, -1);
  assert.ok(first, 'attempt 0 has a seated gateway');
  attempts.push({ entryId: fromHex(ENTRY), attempt: 0, gatewayUrl: first.url });          // did not pay: refunded at expiry
  const second = w.nextGateway(new Uint8Array(32), ENTRY, listed, 0);
  assert.ok(second && second.url !== first.url, 'attempt 1 through the other seated gateway');
  attempts.push({ entryId: fromHex(ENTRY), attempt: 1, gatewayUrl: second.url });         // did not pay either (out of liquidity)
  // days later: many epochs have passed, both A and B pay again and a third gateway C is seated - the payout is still asked of the census epoch only
  const third = w.nextGateway(new Uint8Array(32), ENTRY, listed, 1);
  assert.ok(asked.some((ep) => ep > CENSUS_EPOCH), `a later epoch is read once the census seating is spent: ${[...new Set(asked)].join(', ')}`);
  assert.ok(third, 'HELD for good: the refunded payout never has a gateway again, whatever later epochs seat (ruling #4359 5; #2094 regressed)');
});

test('sm1-federation-31: a held payout re-asked after the census epoch left the seat\'s 6-epoch window finds no seated gateway at all', () => {
  // server.js gatherLiquidity / gatherSeatings: seatedGateways and gateway_seatings keep epochs >= tipEpoch - 6 only; seatedGatewaysOf then answers null
  const tipEpoch = CENSUS_EPOCH + 8;
  const { w } = sender((ep) => (ep >= tipEpoch - 6 ? [SA, SB] : null));
  assert.deepEqual(w.seatedFor(new Uint8Array(32)), [], 'the census epoch was pruned');
  assert.equal(w.seatedGatewaysOf(toHex(TEST_FEDERATION_ID), CENSUS_EPOCH), null);
  const g = w.nextGateway(new Uint8Array(32), ENTRY, [A, B], -1);
  assert.ok(g, 'a payout of a round whose census is 8 epochs back (a held donation share whose recipient answers now) can never be sent');
});

// RULING #4471 (spec, 2026-12-06): failure is judged per epoch; attempt k+1 reads the epoch of attempt k's expiration height; a gateway seated
// again in a later epoch is eligible again; the order is H(payout id || seated node) at every seat.
import { payoutGateway } from '../../arena-protocol/src/winnings-send.js';
const inEpoch = (e, off = 10) => (e + 1) * GATEWAY_EPOCH_BLOCKS + off;   // a height whose gateway epoch is e
const hFirst = (seated, listed, failed = []) => payoutGateway({ payoutId: fromHex(ENTRY), seated, listed, failed });

test('#4471: A and B fail in E - HELD while only E is held; E+1 seats A and B again - the H-ordered first of them; a seat holding more epochs picks the same', () => {
  const E = CENSUS_EPOCH;
  const listed = [A, B];
  let held = new Set([E]);
  const { w, attempts } = sender((ep) => (held.has(ep) ? [SA, SB] : null));
  const g0 = w.nextGateway(new Uint8Array(32), ENTRY, listed, -1);
  assert.equal(g0.url, hFirst([SA, SB], listed).url, 'attempt 0: the H-ordered first of the census seating');
  attempts.push({ entryId: fromHex(ENTRY), attempt: 0, gatewayUrl: g0.url, expiration: inEpoch(E, 50) });
  const g1 = w.nextGateway(new Uint8Array(32), ENTRY, listed, 0);
  assert.ok(g1 && g1.url !== g0.url, 'attempt 1 in the same epoch E: the other seat');
  attempts.push({ entryId: fromHex(ENTRY), attempt: 1, gatewayUrl: g1.url, expiration: inEpoch(E, 120) });
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, listed, 1), null, 'both failed in E and no later epoch held: HELD');
  held = new Set([E, E + 1]);
  const g2 = w.nextGateway(new Uint8Array(32), ENTRY, listed, 1);
  assert.equal(g2 && g2.url, g0.url, 'E+1 seats A and B again: eligible again, the H-ordered first');
  held = new Set([E, E + 1, E + 2, E + 3]);
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, listed, 1).url, g0.url, 'a seat holding later epochs too picks the same epoch and gateway');
});

test('#4471: a later epoch seating C as well - the H-ordered first of A, B, C, whichever it is', () => {
  const E = CENSUS_EPOCH;
  const listed = [A, B, C];
  const { w, attempts } = sender((ep) => (ep === E ? [SA, SB] : ep === E + 1 ? [SA, SB, SC] : null));
  const g0 = w.nextGateway(new Uint8Array(32), ENTRY, listed, -1);
  attempts.push({ entryId: fromHex(ENTRY), attempt: 0, gatewayUrl: g0.url, expiration: inEpoch(E, 40) });
  const g1 = w.nextGateway(new Uint8Array(32), ENTRY, listed, 0);
  attempts.push({ entryId: fromHex(ENTRY), attempt: 1, gatewayUrl: g1.url, expiration: inEpoch(E, 100) });
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, listed, 1).url, hFirst([SA, SB, SC], listed).url);
});

test('#4471: attempt k+1 reads the epoch of attempt k\'s expiration - attempt 0 expired in E+1, which seats A and B: A (or B) by H-order, the failed one too', () => {
  const E = CENSUS_EPOCH;
  const listed = [A, B];
  const { w, attempts } = sender((ep) => (ep >= E && ep <= E + 2 ? [SA, SB] : null));
  const g0 = w.nextGateway(new Uint8Array(32), ENTRY, listed, -1);
  attempts.push({ entryId: fromHex(ENTRY), attempt: 0, gatewayUrl: g0.url, expiration: inEpoch(E + 1) });
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, listed, 0).url, g0.url, 'failed in E, seated again in E+1: the same H-ordered first');
  attempts.push({ entryId: fromHex(ENTRY), attempt: 1, gatewayUrl: g0.url, expiration: inEpoch(E + 1, 90) });
  const g2 = w.nextGateway(new Uint8Array(32), ENTRY, listed, 1);
  assert.ok(g2 && g2.url !== g0.url, 'it failed in E+1 too: not again in E+1, the other one');
});

// RULING #4471 5: a payout HELD - no seated gateway left in the epoch read, or what is left below one more attempt's fees - is named for the
// owner page (GET /owner/held-payouts, WinningsSend.heldList) until a re-send of it is proposed
test('#4471 5: a held payout is named (round, entry, attempts, last gateway, why) and no longer once a re-send through a re-seated gateway is proposed', async () => {
  const E = CENSUS_EPOCH;
  const listed = [A, B];
  let held = new Set([E]);
  const { w, attempts } = sender((ep) => (held.has(ep) ? [SA, SB] : null));
  const planned = [];
  Object.assign(w, { heldPayouts: new Map(), portFor: async () => ({ gateways: async () => ({ gateways: listed, height: inEpoch(E + 1, 5) }),
    fees: async () => ({ ppm: 0n, baseMsat: 0n }) }), invoiceFor: async () => ({ ok: true, invoice: testInvoice({ amountMsat: 1000n, paymentHash: fromHex('ee'.repeat(32)) }), paymentHash: 'ee'.repeat(32) }) });   // one that reads: its end is looked at (kanban #7012)
  w.round.putSendPlan = (r) => planned.push(r);
  w.rowOf = (_rid, _e, at) => planned.find((r) => at === undefined || r.attempt === at) || null;
  w.offerResend = async () => [];
  const g0 = w.nextGateway(new Uint8Array(32), ENTRY, listed, -1);
  attempts.push({ entryId: fromHex(ENTRY), attempt: 0, gatewayUrl: g0.url, expiration: inEpoch(E, 50) });
  const g1 = w.nextGateway(new Uint8Array(32), ENTRY, listed, 0);
  const prev = { entryId: fromHex(ENTRY), attempt: 1, gatewayUrl: g1.url, expiration: inEpoch(E, 120), address: 'w@example.com', invoice: 'lnbcrt0',
    payoutMsat: 90000000n, owedMsat: 90000000n };
  attempts.push(prev);
  const r1 = await w.proposeResend(new Uint8Array(32), prev, null);
  assert.equal(r1.ok, false);
  assert.match(r1.why, /^HELD/);
  const named = w.heldList();
  assert.equal(named.length, 1, 'the held payout is named');
  assert.equal(named[0].entry, ENTRY); assert.equal(named[0].attempts, 2); assert.equal(named[0].lastGateway, g1.url); assert.match(named[0].why, /HELD/);
  // below one more attempt's fees: HELD and named with that reason
  w.portFor = async () => ({ gateways: async () => ({ gateways: listed, height: inEpoch(E + 1, 5) }), fees: async () => ({ ppm: 0n, baseMsat: 100000000n }) });
  held = new Set([E, E + 1]);
  const r2 = await w.proposeResend(new Uint8Array(32), prev, null);
  assert.equal(r2.ok, false);
  assert.match(w.heldList()[0].why, /does not cover the next gateway's fee/);
  // E+1 seats A and B again, the fees fit: the re-send is proposed and the payout no longer named
  w.portFor = async () => ({ gateways: async () => ({ gateways: listed, height: inEpoch(E + 1, 5) }), fees: async () => ({ ppm: 0n, baseMsat: 0n }) });
  const r3 = await w.proposeResend(new Uint8Array(32), prev, null);
  assert.equal(r3.ok, true, r3.why);
  assert.equal(planned.at(-1).gatewayUrl, g0.url, 'through the H-ordered first, re-seated in E+1');
  assert.deepEqual(w.heldList(), [], 'no longer named');
});
