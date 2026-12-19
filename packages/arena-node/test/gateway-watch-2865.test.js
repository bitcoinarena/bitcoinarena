// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #2865: e-cash that leaves a gateway and comes back (2026-11-15: a whole balance spent as e-cash and received again during a
// cleanup) must not keep the gateway red for the 24 h window. balanceCheck answers the e-cash that came back (returnedMsat), and the
// watch nets it against the drops of the same federation still held; a real loss on the way back stays red with exactly that amount.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceCheck } from '../src/gateway-loss.js';
import { readGateway } from '../src/hosts.js';

const T0 = Date.UTC(2026, 10, 15, 6, 29);
const FULL = 200000000000n;

test('#2865 balanceCheck answers the e-cash that came back beyond what the payments explain', () => {
  const up = balanceCheck({ atMs: T0, ecashMsat: '0' }, { atMs: T0 + 180000, ecashMsat: String(FULL) }, []);
  assert.equal(up.over, false); assert.equal(up.unexplainedMsat, '0'); assert.equal(up.returnedMsat, String(FULL));
  const down = balanceCheck({ atMs: T0, ecashMsat: String(FULL) }, { atMs: T0 + 180000, ecashMsat: '0' }, []);
  assert.equal(down.over, true); assert.equal(down.unexplainedMsat, String(FULL)); assert.equal(down.returnedMsat, '0');
});

// one gateway, one federation, an empty payment log (the out-and-back is not a payment); the balance as the test sets it
async function roundTrip(back) {
  let balance = FULL;
  const fetcher = async (url) => {
    const p = new URL(url).pathname, j = (b) => ({ ok: true, status: 200, json: async () => b });
    if (p === '/v1/info') return j({ gateway_state: 'Running', federations: [{ federation_id: 'f1', federation_name: 'A', balance_msat: Number(balance) }] });
    if (p === '/v1/balances') return j({});
    if (p === '/v1/payment_summary') return j(null);
    if (p === '/v1/payment_log') return j([]);
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const g = { name: 'gw-c', base: 'http://gw', passwordFile: '/x' };
  const read = (nowMs, prev) => readGateway(g, { fetcher, readPassword: () => 'pw', nowMs, prev });
  const r0 = await read(T0, null);
  balance = 0n;
  const r1 = await read(T0 + 180000, r0);
  balance = back;
  const r2 = await read(T0 + 360000, r1);
  return { r1, r2 };
}

test('#2865 an out-and-back nets itself: red while the e-cash is out, ok once it is back, the drop netted to 0', async () => {
  const { r1, r2 } = await roundTrip(FULL);
  assert.equal(r1.warning.level, 'bad', 'the whole balance gone with no payment: red');
  assert.equal(r1.watch.drops.length, 1);
  assert.equal(r2.warning.level, 'ok');
  assert.equal(r2.watch.drops.length, 1, 'the drop is kept for the window');
  const d = r2.watch.drops[0];
  assert.equal(d.unexplainedMsat, '0'); assert.equal(d.nettedMsat, String(FULL)); assert.equal(d.over, false);
  // nothing left over: the only rise is the #4039 record of the whole receive and what it netted (msat 0 beyond the drop)
  assert.deepEqual(r2.watch.rises.map((x) => [x.msat, x.grossMsat, x.netted.length]), [['0', String(FULL), 1]]);
});

test('#2865 a real loss on the way back stays red with exactly the missing amount', async () => {
  const lost = 19279134720n;
  const { r2 } = await roundTrip(FULL - lost);
  assert.equal(r2.warning.level, 'bad');
  const d = r2.watch.drops[0];
  assert.equal(d.unexplainedMsat, String(lost)); assert.equal(d.nettedMsat, String(FULL - lost)); assert.equal(d.over, true);
});
