// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4330 step 2 (rulings #4359, #4413): every seat holds a federation's seated gateways for an epoch - the standing seating's node keys,
// each with its own signed gateway claim (URL, Lightning key) - and only those feed payoutGateway; an unseated gateway is never among them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readSeatedGateways } from '../src/seated-gateways.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { payoutGateway } from '../../arena-protocol/src/winnings-send.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const fid = 'f0'.repeat(32);
const keys = [1, 2, 3, 4].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ln = (i) => '02' + String(i).padStart(2, '0').repeat(32);
const claimOf = (i, over = {}) => signGatewayClaim({ node: keys[i].hex, federationId: fid, gatewayUrl: `https://n${i}.example/gateway/`, lightningPubkey: ln(i + 1),
  capacitySats: 300000, pegInSats: 60000, atMs: 1, inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000, ...over }, (h) => schnorr.sign(h, keys[i].secret));

test('the seated gateways are the seating\'s nodes with their own checked claims; a forged, foreign or missing claim is unread', async () => {
  const answers = new Map([
    [`https://s0.example/gateway-claim?federation=${fid}`, claimOf(0)],
    [`https://s1.example/gateway-claim?federation=${fid}`, { ...claimOf(1), gatewayUrl: 'https://evil.example/' }],   // signature no longer covers it
    [`https://s2.example/gateway-claim?federation=${fid}`, claimOf(3)],                                                // another node's claim
  ]);
  const got = await readSeatedGateways({ federationId: fid, seats: [keys[0].hex, keys[1].hex, keys[2].hex, keys[0].hex], verify,
    endpointOf: (node) => `https://s${keys.findIndex((k) => k.hex === node)}.example/`, getJson: async (u) => answers.get(u) || null });
  assert.deepEqual(got.seated, [{ node: keys[0].hex, url: 'https://n0.example/gateway/', lightningPublicKey: ln(1) }]);
  assert.deepEqual(got.unread, [keys[1].hex, keys[2].hex]);
});

test('an unseated gateway declaring the lowest key is never named; the seated one carries the payout', async () => {
  const got = await readSeatedGateways({ federationId: fid, seats: [keys[0].hex], verify, endpointOf: () => 'https://s0.example', getJson: async () => claimOf(0) });
  const g = (url, key) => ({ url, lightningPublicKey: key, modulePublicKey: '03' + '11'.repeat(32), live: true, sendFeeDefault: { baseMsat: 1000n, ppm: 1000n },
    expirationDeltaDefault: 72, expirationDeltaMinimum: 18 });
  const listed = [g('https://evil.example/', '02' + '00'.repeat(31) + '01'), g('https://n0.example/gateway/', ln(1))];
  const pick = payoutGateway({ payoutId: 'ab'.repeat(32), seated: got.seated, listed });
  assert.equal(pick && pick.url, 'https://n0.example/gateway/');
  assert.equal(payoutGateway({ payoutId: 'ab'.repeat(32), seated: got.seated, listed, failed: [keys[0].hex] }), null, 'its seat failed: HELD, never the unseated one');
});
