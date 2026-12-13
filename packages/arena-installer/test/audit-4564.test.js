// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4564 (wf20 d0-outsider-installer #1): the hub's return channel (hub-return.js) went to ANY Lightning node that opened >= 100,000 sat
// to the hub, once per node key, and was never taken back. A stranger with one 100,000 sat coin opens a channel from a fresh key, takes the
// hub's return channel, closes its own channel (gets its coin back) and does it again from the next fresh key: the hub's wallet ends locked
// in return channels to nodes that hold no channel to it any more, and the honest gateway that opens next gets no inbound (short of funds).
// SAFE BEHAVIOUR: a return channel whose peer no longer holds a channel to the hub is closed again (its sats come back to the hub); while
// such channels cannot be taken back the hub opens no more than `maxOrphanSats` of them; and a gateway list, when given, is the door.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubReturnTick } from '../src/hub-return.js';

const key = (c) => `02${c.repeat(64)}`;
const kit = ({ onchain, closeOk = true, withClose = true, isGateway } = {}) => {
  const w = { open: [], onchain, opens: [], closes: [], credit: [] };
  const k = { channels: async () => { w.onchain += w.credit.reduce((a, x) => a + x, 0); w.credit = []; return { ok: true, open: w.open, pending: [] }; },
    funds: async () => ({ ok: true, onchainSats: w.onchain }),
    openTo: async (o) => { w.opens.push(o.pubkey); w.onchain -= o.sats + 500;
      w.open = [...w.open, { peer: o.pubkey, capacitySats: o.sats, active: true, initiator: true, channelPoint: `${'cd'.repeat(32)}:${w.opens.length}` }];
      return { ok: true, fundingTxid: 'ab'.repeat(32) }; },
    state: {}, log: () => {}, isGateway };
  if (withClose) k.close = async ({ channelPoint }) => {
    if (!closeOk) return { ok: false, why: 'peer offline' };
    const c = w.open.find((x) => x.channelPoint === channelPoint); w.closes.push(c.peer);
    w.open = w.open.filter((x) => x !== c); w.credit.push(c.capacitySats - 500);   // the sats come back once the close confirms (next look)
    return { ok: true }; };
  return { w, k };
};
const strangerLoops = async ({ w, k }, n = 3) => {
  for (const c of ['a', 'b', 'c'].slice(0, n)) {
    const s = key(c);
    w.open = [...w.open, { peer: s, capacitySats: 100000, active: true, initiator: false }];
    await hubReturnTick(k);
    w.open = w.open.filter((x) => !(x.peer === s && !x.initiator));   // the stranger's own channel closed; the hub's return channel to it stays
  }
};

test('a stranger recycling one 100,000 sat coin under fresh node keys does not take the honest gateway\'s return channel', async () => {
  const t = kit({ onchain: 3 * 101000 + 5000 });
  await strangerLoops(t);
  const gw = key('d');
  t.w.open = [...t.w.open, { peer: gw, capacitySats: 100000, active: true, initiator: false }];
  const r = await hubReturnTick(t.k);
  assert.ok(r.opened.includes(gw), `the honest gateway gets no return channel (${r.why})`);
  assert.deepEqual(t.w.closes, [key('a'), key('b'), key('c')], 'each return channel whose peer left is closed again');
  assert.equal((await hubReturnTick(t.k)).opened.length, 0, 'once per key: a closed-back return channel is not reopened');
});

test('return channels that cannot be taken back are capped: the hub stops (fails closed) instead of draining its wallet', async () => {
  for (const opts of [{ closeOk: false }, { withClose: false }]) {
    const t = kit({ onchain: 10 * 101000, ...opts });
    await strangerLoops(t);
    assert.equal(t.w.opens.length, 1, `one orphan return channel at most (maxOrphanSats = RETURN_SATS), not ${t.w.opens.length}`);
  }
});

test('with a gateway list, only a listed gateway gets a return channel', async () => {
  const gw = key('d');
  const t = kit({ onchain: 10 * 101000, isGateway: (pk) => pk === gw });
  t.w.open = [{ peer: key('a'), capacitySats: 100000, active: true, initiator: false }, { peer: gw, capacitySats: 100000, active: true, initiator: false }];
  const r = await hubReturnTick(t.k);
  assert.deepEqual([r.opened, t.w.opens], [[gw], [gw]]);
});
