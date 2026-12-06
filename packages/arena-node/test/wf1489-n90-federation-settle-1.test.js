// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 n90 (malicious guardian / gateway), kanban #4330: THE WINNINGS GATEWAY WAS PICKED BY A KEY THE GATEWAY DECLARES FOR ITSELF.
//
// The stake-lock tool's `gateways` mode lists the UNION of every guardian's registered gateway URLs, each with the Lightning key its own
// routing_info answers. lowestLiveGateway() named the lowest such key for every winnings contract and sendPlanStands() made every seat insist
// on it: one guardian listing a gateway that declares a tiny key took every send, never paid, and took each re-send through its next URL.
//
// Ruled (#4359 comment 12674, #4413 comment 12935), step 3: for a round at or above the 1.9.31 cut-over, a payout goes only through a gateway
// SEATED for its federation in the epoch of its census height, ordered by H(tag || entry || seated node key); a delta over 144 blocks (or fees
// over the cap - on 1.9 GATEWAY_SEND_FEE_LIMIT) is skipped; a re-send never returns to a seat that failed the payout, by any URL; none left is
// HELD. A round below the cut-over pays as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { secp256k1 } from '@noble/curves/secp256k1.js';

import { lowestLiveGateway, sendPlanStands, payoutGateway } from '../../arena-protocol/src/winnings-send.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { usePriceFrontTableForTest } from '../../arena-protocol/src/price-front-cutover.js';
import { WinningsSend } from '../src/winnings-send.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

// The smallest-x valid compressed points: keys an attacker's gateway just declares in routing_info.
function tinyKeys(n) {
  const out = [];
  for (let x = 1n; out.length < n; x += 1n) {
    const hex = '02' + x.toString(16).padStart(64, '0');
    try { secp256k1.Point.fromHex(hex); out.push(hex); } catch { /* not on the curve */ }
  }
  return out;
}
const pk = (b) => toHex(secp256k1.getPublicKey(new Uint8Array(32).fill(b), true));
const node = (b) => toHex(secp256k1.getPublicKey(new Uint8Array(32).fill(b), true).slice(1));

const honest = (url, keyByte, modByte, terms = {}) => ({ url, live: true, lightningPublicKey: pk(keyByte), modulePublicKey: pk(modByte),
  // within the 2.0 reference fee cap (ruling #4413: 1,000 ppm + 10,000 msat where the record names none)
  sendFeeDefault: { baseMsat: 2000n, ppm: 800n }, expirationDeltaDefault: 144, expirationDeltaMinimum: 72, ...terms });
const evil = (url, key) => ({ url, live: true, lightningPublicKey: key, modulePublicKey: pk(0x66),
  sendFeeDefault: { baseMsat: 100_000n, ppm: 15_000n }, expirationDeltaDefault: 1440, expirationDeltaMinimum: 1440 });
const seat = (b, g) => ({ node: node(b), url: g.url, lightningPublicKey: g.lightningPublicKey });

const GW = [honest('https://gw-a.example', 0x11, 0x21), honest('https://gw-b.example', 0x12, 0x22),
  honest('https://gw-c.example', 0x13, 0x23), honest('https://gw-d.example', 0x14, 0x24)];
const SEATED = GW.map((g, i) => seat(0x41 + i, g));
const EVIL = tinyKeys(4).map((k, i) => evil(`https://evil-${i}.example`, k));
const LISTED = [...GW, ...EVIL];
const ENTRY = 'ab'.repeat(32);

// a WinningsSend over one judged (regtest, census 900000) round and its attempt rows
function sender({ seated = SEATED, attempts = [] } = {}) {
  const asked = [];
  const w = Object.create(WinningsSend.prototype);
  Object.assign(w, { round: { sendAttemptsOf: () => attempts },
    roundContractOf: () => ({ networkId: NETWORK_ID_REGTEST, federationId: TEST_FEDERATION_ID, censusHeight: 900000 }),
    seatedGatewaysOf: (fid, ep) => { asked.push([fid, ep]); return ep === Math.floor(900000 / 144) - 1 ? seated : null; } });   // kanban #4459: the census epoch's seating only
  return { w, asked, attempts };
}

test('#4330: the unseated gateway with the smallest key is never named; a seated one is', () => {
  assert.equal(lowestLiveGateway(LISTED).url, 'https://evil-0.example', 'the old rule (still the rule below the cut-over) named the attacker');
  const { w, asked } = sender();
  const gw = w.nextGateway(new Uint8Array(32), ENTRY, LISTED, -1);
  assert.ok(gw && GW.some((g) => g.url === gw.url), `a seated gateway carries the payout, not ${gw && gw.url}`);
  assert.equal(asked[0][1], Math.floor(900000 / 144) - 1, 'the seats of the epoch of the round\'s census height');
});

test('#4330: an honest plan through the seated payout gateway stands as to its gateway; the attacker\'s plan does not', () => {
  const first = payoutGateway({ payoutId: fromHex(ENTRY), seated: SEATED, listed: LISTED });
  const base = { invoice: 'lntb1', paymentHash: '00'.repeat(32), expiration: 600n };
  const args = { payoutMsat: 1_000_000n, gateways: LISTED, height: 500, metadata: '[]', network: 'testnet4', payee: '02'.repeat(33), payeeOf: () => '02'.repeat(33),
    seated: SEATED, payoutId: fromHex(ENTRY) };
  const ok = sendPlanStands({ plan: { ...base, gatewayUrl: first.url, gatewayPk: first.modulePublicKey }, ...args });
  assert.ok(!/gateway/.test(ok.why || ''), `the seated payout gateway is taken (any refusal is about the invoice): ${ok.why}`);
  const bad = sendPlanStands({ plan: { ...base, gatewayUrl: 'https://evil-0.example', gatewayPk: pk(0x66) }, ...args });
  assert.match(bad.why, /seated payout gateway/);
});

test('#4330: four re-sends go to four different seated gateways, never back to a failed seat by another URL; then HELD', () => {
  // the first seat of the order also lists a second URL with a second Lightning key: one gateway, failed once
  const order = SEATED.map((s) => payoutGateway({ payoutId: fromHex(ENTRY), seated: [s], listed: LISTED })).filter(Boolean);
  assert.equal(order.length, 4);
  const firstSeat = payoutGateway({ payoutId: fromHex(ENTRY), seated: SEATED, listed: LISTED }).seatedNode;
  const twin = honest('https://gw-twin.example', 0x19, 0x29);
  const listed = [...LISTED, twin];
  const { w, attempts } = sender();
  const chosen = [];
  for (let a = 0; a < 4; a++) {
    const gw = w.nextGateway(new Uint8Array(32), ENTRY, listed, a - 1);
    assert.ok(gw, `attempt ${a} has a seated gateway`);
    chosen.push(gw.url);
    attempts.push({ entryId: fromHex(ENTRY), attempt: a, gatewayUrl: gw.url });
  }
  assert.equal(new Set(chosen).size, 4, `four different gateways: ${chosen.join(', ')}`);
  assert.ok(chosen.every((u) => u.startsWith('https://gw-') && u !== twin.url), chosen.join(', '));
  assert.equal(chosen[0], SEATED.find((s) => s.node === firstSeat).url);
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, listed, 3), null, 'every seat failed it: HELD, never an unseated gateway');
});

test('#4330: a seated gateway over the delta cap is skipped; the 1.9 fee cap is the protocol limit; no seated gateway is HELD', () => {
  const slow = { ...SEATED[0] };
  const listed = [honest('https://gw-a.example', 0x11, 0x21, { expirationDeltaDefault: 1440, expirationDeltaMinimum: 1440 }), GW[1]];
  assert.equal(payoutGateway({ payoutId: fromHex(ENTRY), seated: [slow, SEATED[1]], listed }).url, GW[1].url, 'a 1440-block delta is skipped');
  const dear = [honest('https://gw-a.example', 0x11, 0x21, { sendFeeDefault: { baseMsat: 100_000n, ppm: 15_000n } })];
  assert.equal(payoutGateway({ payoutId: fromHex(ENTRY), seated: [SEATED[0]], listed: dear }).url, GW[0].url, 'on 1.9 the declared maximum is taken when seated');
  // 2.0 (ruling #4413): the seat judges by the record's gatewayFeeMax, else GATEWAY_FEE_MAX_REFERENCE - the same dear gateway is skipped: HELD
  { const { w: w2 } = sender({ seated: [SEATED[0]] });
    assert.deepEqual(w2.feeMaxFor(new Uint8Array(32)), { baseMsat: 10_000n, ppm: 1000n }, 'no record: the reference');
    assert.equal(w2.nextGateway(new Uint8Array(32), ENTRY, dear, -1), null, 'a seated gateway over the reference cap carries no payout on 2.0');
    w2.feeMaxOf = () => ({ baseMsat: 100_000n, ppm: 15_000n });
    assert.equal(w2.nextGateway(new Uint8Array(32), ENTRY, dear, -1).url, GW[0].url, 'a record naming a higher gatewayFeeMax takes it'); }
  const { w } = sender({ seated: null });
  assert.deepEqual(w.seatedFor(new Uint8Array(32)), [], 'no seated gateways held: none');
  assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, LISTED, -1), null, 'HELD');
  const r = sendPlanStands({ plan: { invoice: 'lntb1', gatewayUrl: GW[0].url }, payoutMsat: 1n, gateways: LISTED, height: 1, metadata: '[]', network: 'regtest',
    payee: '02'.repeat(33), payeeOf: () => '02'.repeat(33), seated: [], payoutId: fromHex(ENTRY) });
  assert.match(r.why, /^HELD/);
});

test('#4330: a round below the 1.9.31 cut-over pays as before (the lowest live key)', () => {
  usePriceFrontTableForTest({ regtest: 10_000_000, testnet4: null, mainnet: null });
  try {
    const { w, asked } = sender();
    assert.equal(w.seatedFor(new Uint8Array(32)), undefined);
    assert.equal(w.nextGateway(new Uint8Array(32), ENTRY, LISTED, -1).url, 'https://evil-0.example', 'unchanged below the height');
    assert.equal(asked.length, 0);
  } finally { usePriceFrontTableForTest(null); }
});
