// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4330 step 4 (ruling #4359): a reserve payout above the 1.9.31 cut-over goes only through a gateway SEATED for its federation in the
// epoch of its decision height. One guardian listing an unseated gateway with the smallest Lightning key no longer takes it; with no seated
// gateway the payout is HELD (no plan, not SHORT); below the cut-over it pays as before (the lowest live key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAYOUT } from '../src/reserve-payout.js';
import { usePriceFrontTableForTest } from '../../arena-protocol/src/price-front-cutover.js';
import { world, GW, PROPOSAL } from './reserve-payout-fixture.js';

const EVIL = { ...GW, url: 'https://evil.example/', lightningPublicKey: '02' + '01'.repeat(32), modulePublicKey: '03' + 'ee'.repeat(32) };
const SEATED_NODE = '5e'.repeat(32);
const ABOVE = { regtest: 0, testnet4: 0, mainnet: 0 };

function evilWorld(seatedGatewaysOf) {
  const asked = [];
  const w = world({ more: () => ({ seatedGatewaysOf: (fid, epoch) => { asked.push([fid, epoch]); return seatedGatewaysOf(fid, epoch); } }) });
  const height = () => w.fed.height;
  w.port.gateways = async () => ({ gateways: [EVIL, GW], height: height() });
  return { w, asked };
}

test('4330-4a: above the cut-over the reserve payout goes through the seated gateway, never the unseated one with the smallest key', async () => {
  usePriceFrontTableForTest(ABOVE);
  try {
    const { w, asked } = evilWorld(() => [{ node: SEATED_NODE, url: GW.url, lightningPublicKey: GW.lightningPublicKey }]);
    const [r] = await w.seats[0].api.round({ height: 500 });
    const plan = w.seats[0].api.stateOf(PROPOSAL)?.plan;
    console.log('  MEASURED 4330-4a:', JSON.stringify({ state: r && r.state, why: r && r.why, gateway: plan && plan.gatewayUrl, epochAsked: asked[0] }));
    assert.equal(plan && plan.gatewayUrl, GW.url, 'the plan names the seated gateway');
    assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], r.why);
    assert.deepEqual(asked[0], ['b1'.repeat(32), Math.floor(500 / 144) - 1], 'the epoch of the decision height');
  } finally { usePriceFrontTableForTest(null); }
});

test('4330-4b: above the cut-over with no seated gateway held, the payout is HELD: no plan, nothing sent, never SHORT', async () => {
  usePriceFrontTableForTest(ABOVE);
  try {
    const { w } = evilWorld(() => null);
    const out = await w.seats[0].api.round({ height: 500 });
    const rec = w.seats[0].api.stateOf(PROPOSAL);
    console.log('  MEASURED 4330-4b:', JSON.stringify({ out, state: rec && rec.state, submits: w.fed.submits.length, payments: w.fed.payments.length }));
    assert.deepEqual([w.fed.submits.length, w.fed.payments.length], [0, 0], 'nothing sent through the unseated gateway');
    assert.ok(!rec || rec.state !== PAYOUT.SHORT, 'not SHORT for good');
    assert.ok(out.every((x) => x.ok === false), JSON.stringify(out));
  } finally { usePriceFrontTableForTest(null); }
});

test('4330-4c: below the cut-over the payout pays as before, through the lowest live key', async () => {
  const { w, asked } = evilWorld(() => [{ node: SEATED_NODE, url: GW.url, lightningPublicKey: GW.lightningPublicKey }]);
  const [r] = await w.seats[0].api.round({ height: 500 });
  assert.deepEqual([r.ok, r.state], [true, PAYOUT.PAID], r.why);
  assert.equal(w.seats[0].api.stateOf(PROPOSAL).plan.gatewayUrl, EVIL.url, 'below the cut-over: unchanged');
  assert.equal(asked.length, 0, 'the seated gateways are not read below the cut-over');
});
