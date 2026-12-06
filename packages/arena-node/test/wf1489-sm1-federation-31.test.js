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
