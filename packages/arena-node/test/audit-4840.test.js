// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4840 (audit wf20 e0-collusion-custody 1): ONE SEATED GATEWAY NODE SERVES TWO SIGNED CLAIMS. The gateway seating names node keys
// only; each seat read the node's own GET /gateway-claim and took whatever validly signed claim it was served. A node serving its listed
// gateway to half of the seats and another (or none) to the rest split the seats' payoutGatewayOrder: every plan through it was refused by
// the other half and its payouts stayed HELD all epoch. Now every seat also reads the claims the other seats hold (?node=&epoch=), keeps
// what it saw, and a node whose claims name two gateways is no payout gateway at any seat.
// SAFE: after the seats' next read, every honest seat names the same payout gateway for a payout, whatever a seated node served to whom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { readSeatedGateways } from '../src/seated-gateways.js';
import { signGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { payoutGateway, sendPlanStands } from '../../arena-protocol/src/winnings-send.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const fid = 'f0'.repeat(32);
const keys = [1, 2, 3].map((n) => { const secret = new Uint8Array(32).fill(n); return { secret, hex: toHex(schnorr.getPublicKey(secret)) }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const ln = (i) => '02' + String(i).padStart(2, '0').repeat(32);
const claimOf = (i, over = {}) => signGatewayClaim({ node: keys[i].hex, federationId: fid, gatewayUrl: `https://n${i}.example/gateway/`, lightningPubkey: ln(i + 1),
  capacitySats: 300000, pegInSats: 60000, atMs: 1, inboundSats: 150000, outboundSats: 150000, outsideInboundSats: 150000, ...over }, (h) => schnorr.sign(h, keys[i].secret));
const g = (url, key) => ({ url, lightningPublicKey: key, modulePublicKey: '03' + '11'.repeat(32), live: true, sendFeeDefault: { baseMsat: 1000n, ppm: 1000n },
  expirationDeltaDefault: 72, expirationDeltaMinimum: 18 });
const listed = [0, 1, 2].map((i) => g(`https://n${i}.example/gateway/`, ln(i + 1)));
const seatsOf = keys.map((k) => k.hex);

// two honest seats, A and B; node 0 answers each with its own pick; each seat serves what it holds at ?node=&epoch=
async function twoSeats(served) {
  const views = { A: null, B: null };
  const asked = [];
  const read = (me) => readSeatedGateways({ federationId: fid, epoch: 7, seats: seatsOf, verify, peers: [me === 'A' ? 'https://seatB.example' : 'https://seatA.example'],
    held: views[me] ? views[me].claims : {},
    endpointOf: (node) => `https://s${keys.findIndex((k) => k.hex === node)}.example`,
    getJson: async (u) => {
      asked.push(u);
      const peer = /^https:\/\/seat([AB])\.example\/gateway-claim\?federation=([0-9a-f]+)&node=([0-9a-f]+)&epoch=7$/.exec(u);
      if (peer) { const v = views[peer[1]]; return { claims: (v && v.claims && v.claims[peer[3]]) || [] }; }
      const i = Number(/s(\d)\.example/.exec(u)[1]);
      return i === 0 ? served[me] : claimOf(i);
    } });
  for (let pass = 0; pass < 2; pass++) { views.A = await read('A'); views.B = await read('B'); }
  return { ...views, asked };
}

function payoutWhereNode0First() {
  const all = [0, 1, 2].map((i) => ({ node: keys[i].hex, url: `https://n${i}.example/gateway/`, lightningPublicKey: ln(i + 1) }));
  for (let i = 0; i < 64; i++) { const id = toHex(new Uint8Array(32).fill(i)); const p = payoutGateway({ payoutId: id, seated: all, listed }); if (p && p.seatedNode === keys[0].hex) return id; }
  return null;
}

function agree(A, B, payoutId) {
  const atA = payoutGateway({ payoutId, seated: A.seated, listed });
  const atB = payoutGateway({ payoutId, seated: B.seated, listed });
  assert.ok(atA && atB, 'a payout gateway at both seats');
  const said = sendPlanStands({ plan: { invoice: 'lntb1x', gatewayUrl: atA.url, gatewayPk: atA.modulePublicKey, paymentHash: '00'.repeat(32), expiration: 100 },
    payoutMsat: 100000n, gateways: listed, height: 50, metadata: '', network: 'testnet4', payee: '02' + '22'.repeat(32), payeeOf: () => '02' + '22'.repeat(32),
    seated: B.seated, payoutId, failed: [] });
  assert.ok(said.ok || !/seated payout gateway this signer node orders first/.test(said.why), `seat B refuses seat A's plan on the gateway: ${said.why}`);
  assert.equal(atB.url, atA.url, 'every honest seat names the same payout gateway for the same payout');
}

test('a seated node serving two signed claims to two seats is seen equivocating at both: the seats agree on the payout gateway', async () => {
  const payoutId = payoutWhereNode0First();
  assert.ok(payoutId, 'some payout ranks node 0 first');
  const { A, B, asked } = await twoSeats({ A: claimOf(0), B: claimOf(0, { gatewayUrl: 'https://n0-elsewhere.example/gateway/', atMs: 2 }) });
  assert.ok(asked.some((u) => u.includes('&node=')), 'the other seat is asked for the claims it holds');
  assert.deepEqual(A.equivocated, [keys[0].hex]); assert.deepEqual(B.equivocated, [keys[0].hex]);
  assert.deepEqual(A.seated, B.seated);
  agree(A, B, payoutId);
});

test('a seated node answering one seat and not the other: the other seat takes the claim the first holds', async () => {
  const payoutId = payoutWhereNode0First();
  const { A, B } = await twoSeats({ A: claimOf(0), B: null });
  assert.deepEqual(B.unread, []); assert.deepEqual(A.seated, B.seated);
  agree(A, B, payoutId);
  assert.equal(payoutGateway({ payoutId, seated: B.seated, listed }).seatedNode, keys[0].hex);
});

test('a renewed claim (later atMs, the same gateway) is no equivocation', async () => {
  const { A, B } = await twoSeats({ A: claimOf(0), B: claimOf(0, { atMs: 3600001, capacitySats: 400000 }) });
  assert.deepEqual(A.equivocated, []); assert.deepEqual(B.equivocated, []);
  assert.deepEqual(A.seated.map((s) => s.node), seatsOf); assert.deepEqual(A.seated, B.seated);
});

test('a forged or foreign claim relayed by a seat is not taken', async () => {
  const forged = { ...claimOf(0), gatewayUrl: 'https://evil.example/gateway/' };
  const got = await readSeatedGateways({ federationId: fid, epoch: 7, seats: [keys[0].hex], verify, peers: ['https://seatX.example'],
    endpointOf: () => 'https://s0.example', getJson: async (u) => (u.includes('&node=') ? { claims: [forged, claimOf(1), claimOf(0, { federationId: 'aa'.repeat(32) })] } : claimOf(0)) });
  assert.deepEqual(got.equivocated, []);
  assert.deepEqual(got.seated, [{ node: keys[0].hex, url: 'https://n0.example/gateway/', lightningPublicKey: ln(1) }]);
});

// kanban #6329 (audit #6135): a node that moved its gateway before the epoch did not equivocate - its older claim, handed on by another seat, takes nothing away
const T = Date.UTC(2026, 11, 22), DAY = 86400000;
const readOf = (own, relayed, over = {}) => readSeatedGateways({ federationId: fid, epoch: 7, seats: [keys[0].hex], verify, peers: ['https://seatA.example', 'https://seatB.example'], endpointOf: () => 'https://s0.example',
  since: T, until: T + 2 * DAY, getJson: async (u) => (u.includes('&node=') ? { claims: u.startsWith('https://seatA') ? relayed : [] } : own), ...over });
const before = (d) => claimOf(0, { gatewayUrl: `https://n0-was-${d}.example/gateway/`, atMs: T - d * DAY }), now0 = claimOf(0, { atMs: T + DAY });

test('#6329 a claim from before the epoch does not stand against the one the node stands by: seated, whichever came first and whoever answers', async () => {
  for (const got of [await readOf(now0, [before(30)]), await readOf(null, [before(30), before(40)], { held: { [keys[0].hex]: [now0] } }), await readOf(null, [before(30), now0]),
    await readOf(now0, [], { held: { [keys[0].hex]: [before(30), before(40)] } })]) {
    assert.deepEqual([got.equivocated, got.seated.map((x) => x.url)], [[], ['https://n0.example/gateway/']]);
    assert.deepEqual(got.claims[keys[0].hex], [now0], 'only the claim it stands by is handed on');
  }
});

test('#6329 a past epoch read again: the claim signed in it stands, not the one the node signed after it', async () => {
  const got = await readOf(claimOf(0, { gatewayUrl: 'https://n0-later.example/gateway/', atMs: T + 3 * DAY }), [now0]);
  assert.deepEqual([got.equivocated, got.seated.map((x) => x.url)], [[], ['https://n0.example/gateway/']]);
});

test('#6329 two gateways signed inside the epoch, or two of which neither is, still equivocate; so do any two where the times are not known', async () => {
  const other = claimOf(0, { gatewayUrl: 'https://n0-other.example/gateway/', atMs: T + DAY + 1 });
  assert.deepEqual((await readOf(now0, [before(30), other])).equivocated, [keys[0].hex]);
  assert.deepEqual((await readOf(before(1), [before(30)])).equivocated, [keys[0].hex]);
  assert.deepEqual((await readOf(now0, [before(30)], { since: null, until: null })).equivocated, [keys[0].hex]);
});
