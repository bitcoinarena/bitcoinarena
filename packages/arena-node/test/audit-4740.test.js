// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4740 (audit #4535 wf20 d1-pat-halt-3): tools/arbiter.mjs learnCarrierPayouts kept the FIRST row any seat listed per txid:outIdx for good,
// with the msat and `into` that seat wrote. One seat listed ahead of the honest carrier copied the carrier's real payout outpoint with face-1 msat:
// the arbiter served the forged row, the page's refund was refused and the player's guardian-bond payout was never collected. A seat could also add
// rows for made-up txids on every pass. Safe: a row is checked in this set's own client of the federation it names before it is served; without one,
// a claim two seats list differently is served by neither.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { collectLiquidationPayouts, liquidationKeyFor } from '../../arena-client/src/liquidation-claim.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const src = readFileSync(new URL('../tools/arbiter.mjs', import.meta.url), 'utf8');
const a = src.indexOf('async function learnCarrierPayouts'), b = src.indexOf("// THIS ARBITER'S OWN RE-CHECK OF A THEFT");
const c = src.indexOf('const liquidationPayouts'), d = src.indexOf('// EVERY REFUSED NOTE KEPT');
assert.ok(a > 0 && b > a && c > 0 && d > c, 'learnCarrierPayouts and liquidationPayouts found in tools/arbiter.mjs');

const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const curve = { pointX: (s) => new Uint8Array(32).map((_, i) => s[i] ^ 0x5a) };
const seed = new Uint8Array(32).fill(5);
const FED = 'ab'.repeat(32), SAFE = 'ee'.repeat(32), OTHER = 'dd'.repeat(32), NONCE = '01'.repeat(33), REAL_TX = '77'.repeat(32);
const { payoutPk } = liquidationKeyFor(seed, FED, curve);
const FACE = '50000000';
const claims = { claimed: () => [{ nonce: NONCE, amountMsat: FACE, height: 370, payoutPk }] };
const row = (msat, { txid = REAL_TX, into = SAFE, outIdx = 0 } = {}) => ({ federation: FED, escrows: [{ start: 'aa'.repeat(32), carried: [{ index: 0, into, payouts: [{ nonce: NONCE, payoutPk, msat, txid, outIdx }] }] }] });
// the safe federation's contract at the real outpoint: FACE msat to the claim's key (the refund the page makes)
const idOf = (f) => `${f.paymentImage.kind}:${toHex(f.paymentImage.bytes)}|${f.amountMsat}|${toHex(f.claimPk)}|${toHex(f.refundPk)}|${f.expiration}`;
const realId = idOf({ paymentImage: { kind: 'hash', bytes: new Uint8Array(32) }, amountMsat: FACE, claimPk: fromHex(payoutPk), refundPk: fromHex(payoutPk), expiration: 0 });
const safePort = { asked: 0, async status(o) { this.asked += 1; return { blockCount: 1, stored: toHex(o.txid) === REAL_TX && Number(o.outIdx) === 0 ? { contractId: realId, blocksLeft: 0 } : null }; },
  async contractId(f) { return idOf(f); } };

function arbiterWith(listings, ports) {
  const seats = Object.keys(listings);
  const get = async (url) => listings[url.replace(/\/liquidations$/, '')];
  const state = {};
  const fns = new Function('state', 'seats', 'get', 'claims', 'keep', 'env', 'carrierPortOf', 'fromHex', 'say',
    `${src.slice(a, b)}\n${src.slice(c, d)}\nreturn { learnCarrierPayouts, liquidationPayouts };`)(state, seats, get, claims, () => {}, {}, (fid) => ports[fid] || null, fromHex, () => {});
  return { ...fns, state };
}
async function collect(listed) {
  const refunds = [];
  const client = { refund: async (txid, outIdx, fields) => { const f = JSON.parse(fields); refunds.push([txid, outIdx, f.amountMsat]);
    return JSON.stringify(txid === REAL_TX && outIdx === 0 && f.amountMsat === FACE ? { accepted: true } : { accepted: false, stored_before: { amount: FACE }, error: 'the contract does not match' }); } };
  const got = await collectLiquidationPayouts({ listed, seed, curve, clientFor: async () => client, storage: store(), federations: [FED] });
  return { got, refunds };
}

test('kanban #4740: a seat ahead of the carrier copying its outpoint with another msat no longer decides the payout (checked in this set\'s client)', async () => {
  const { learnCarrierPayouts, liquidationPayouts } = arbiterWith({ 'http://hostile': { liquidations: [row('49999999')] }, 'http://carrier': { liquidations: [row(FACE)] } }, { [SAFE]: safePort });
  for (let pass = 0; pass < 3; pass++) await learnCarrierPayouts();
  const listed = { payouts: liquidationPayouts() };
  const { got, refunds } = await collect(listed);
  console.log('  MEASURED 4740 checked:', JSON.stringify({ arbiterLists: listed.payouts.map((p) => [p.txid.slice(0, 8), p.outIdx, p.msat, p.carrier]), refunds }));
  assert.deepEqual(listed.payouts.map((p) => p.msat), [FACE], 'only the carrier\'s row, the one the safe federation holds, is listed');
  assert.ok(got.some((g) => g.ok && g.txid === REAL_TX), 'the player collects its real guardian-bond payout');
});

test('kanban #4740: a wrong federation (`into`) copied by a seat is not served either', async () => {
  const { learnCarrierPayouts, liquidationPayouts } = arbiterWith({ 'http://hostile': { liquidations: [row(FACE, { into: OTHER })] }, 'http://carrier': { liquidations: [row(FACE)] } }, { [SAFE]: safePort });
  await learnCarrierPayouts();
  assert.deepEqual(liquidationPayouts().map((p) => p.into), [SAFE]);
});

test('kanban #4740: without a client of that federation a contested claim is served by no seat, an uncontested one still is', async () => {
  const hostile = arbiterWith({ 'http://hostile': { liquidations: [row('49999999')] }, 'http://carrier': { liquidations: [row(FACE)] } }, {});
  for (let pass = 0; pass < 2; pass++) await hostile.learnCarrierPayouts();
  assert.deepEqual(hostile.liquidationPayouts(), [], 'no seat\'s forged msat is served');
  const alone = arbiterWith({ 'http://carrier': { liquidations: [row(FACE)] }, 'http://other': { liquidations: [] } }, {});
  await alone.learnCarrierPayouts();
  assert.deepEqual(alone.liquidationPayouts().map((p) => [p.txid, p.msat]), [[REAL_TX, FACE]]);
  // an earlier pass's first-wins row (state before the fix) is dropped once a seat contests it
  const old = arbiterWith({ 'http://hostile': { liquidations: [row('49999999')] }, 'http://carrier': { liquidations: [row(FACE)] } }, {});
  old.state.carried = { [FED]: { [`${REAL_TX}:0`]: { payoutPk, msat: '49999999', txid: REAL_TX, outIdx: 0, into: SAFE, nonce: NONCE, part: 'claim', carrier: 'http://hostile' } } };
  await old.learnCarrierPayouts();
  assert.deepEqual(old.liquidationPayouts(), []);
});

test('kanban #4740: made-up txids for a real claim are refused and bounded', async () => {
  const junk = { federation: FED, escrows: [{ start: 'aa'.repeat(32), carried: [{ index: 0, into: SAFE, payouts: Array.from({ length: 200 }, (_, i) => ({ nonce: NONCE, payoutPk, msat: FACE, txid: (i + 1).toString(16).padStart(64, '0'), outIdx: 0 })) }] }] };
  safePort.asked = 0;
  const { learnCarrierPayouts, liquidationPayouts, state } = arbiterWith({ 'http://hostile': { liquidations: [junk] }, 'http://carrier': { liquidations: [row(FACE)] } }, { [SAFE]: safePort });
  for (let pass = 0; pass < 3; pass++) await learnCarrierPayouts();
  assert.deepEqual(liquidationPayouts().map((p) => p.txid), [REAL_TX]);
  assert.equal(Object.keys(state.carried[FED]).length, 1);
  assert.ok(safePort.asked <= 8, `the federation was asked ${safePort.asked} times for 200 junk rows over 3 passes`);
});
