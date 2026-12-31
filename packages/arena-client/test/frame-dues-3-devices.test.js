// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// frame-dues, two devices and a lost one. The set-up and the stand-ins are in frame-dues-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { identityBoundDigest } from '../../arena-protocol/src/identity-proof.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import {
  MIN, DAY, SEATS, NODES, SEAT1, SEED, STAKE, PAYOUT, wait, disk, scene, idOf, roundKeyOf, FEE, devices, SAID, lostDevice, alone,
} from './frame-dues-fixture.js';

test('#6892 called off, the tab closed after the stake: the frame says what comes back and at which block; at the expiry the stake and its fee lock are back, once', async () => {
  const s = scene(), a = await s.open(); await s.stake(a, true, FEE); const base = s.fed.bal; s.at(30 * MIN); const b = await s.open(), early = await b.ask('collect', { contract: s.contractHex, order: 0 });
  assert.deepEqual([early.ok, early.collected, early.open, early.back], [true, false, true, { msat: String(STAKE + FEE), block: 1144, now: 1003, blockSecs: 600 }], early.why); assert.equal(s.fed.bal, base);
  s.at(23 * 60 * MIN); const late = await (await s.open()).ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([late.back.block, late.back.now, late.back.blockSecs], [1144, 1138, 600]); assert.equal(s.fed.bal, base, 'not a block too early');
  s.at(25 * 60 * MIN); const c = await s.open(); await c.pass(); await wait(300); await c.pass(); assert.deepEqual([s.fed.bal - base, [...s.fed.paid].sort()], [STAKE + FEE, [STAKE, FEE].sort()]); await (await s.open()).pass(); assert.equal(s.fed.paid.length, 2, 'once');
});
for (const [name, end, what, sum] of [['won', (s) => { s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(10 * MIN); }, 'payout', PAYOUT], ['called off, back at the expiry', (s) => s.at(3 * DAY), 'stake', STAKE]]) test(`#6892 two devices, a round ${name}: the money arrives once, the second says that the other one had it, never lost, and the first never says so`, async () => {
  const s = scene(), d = await devices(s, () => end(s)), x = await d.ask(d.other); assert.equal(x.collected, true, x.why); const y = await d.ask(d.one), again = await d.ask(d.other);
  assert.deepEqual([s.fed.bal - d.base, s.fed.paid, y.collected, y.elsewhere, y.lost, again.elsewhere, again.lost], [sum, [sum], false, { what, msat: String(sum) }, false, null, false], y.why);
});
test('#6892 two devices at the very same moment: the redeem that comes second brings nothing, and is not said as won here', async () => {
  const s = scene(), d = await devices(s, () => { s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.at(10 * MIN); }); s.fed.first = true; const x = await d.ask(d.one); assert.equal(x.collected, false); assert.equal(s.fed.bal, d.base);
  const y = await d.ask(d.one); assert.deepEqual([y.elsewhere, y.lost, s.fed.bal - d.base], [{ what: 'payout', msat: String(PAYOUT) }, false, 0n]);
});
test('#6892 a stake the seats handed back on the other device is not lost; one that went to the pool is', async () => {
  for (const handed of [true, false]) { const s = scene(), a = await s.open(); await s.stake(a); s.settle('02' + 'ac'.repeat(32), true); s.S.handed = handed; s.at(10 * MIN); const l = await a.ask('collect', { contract: s.contractHex, order: 0 });
    assert.deepEqual([l.lost, l.elsewhere], handed ? [false, { what: 'stake', msat: String(STAKE) }] : [true, null], l.why); }
});
test('#6892 lost device, the round won: the new browser finds the payout with the wallet alone, says so once and collects it once', async () => {
  const { s, disk, b, base, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); }); assert.equal(s.fed.bal, base, 'nothing before the look');
  await look(); await wait(300); const found = await look(); assert.deepEqual(found.map((f) => [f.round, f.state, f.msat]), [[s.ridHex, 'coming', String(PAYOUT)]]); assert.equal(s.fed.bal - base, PAYOUT); await b.pass(); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const again = await s.open(SEED, null, NODES, disk), n = s.S.listed; assert.deepEqual(await SAID(again)(), []); s.at(DAY + 7 * 60 * MIN); assert.deepEqual(await SAID(again)(), [], 'six hours later it is known to be over'); assert.ok(s.S.listed > n); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device, the round called off: the new browser says when the stake comes back, over a reload too, and has it then', async () => {
  const { s, disk, base, look } = await lostDevice((x) => x.at(60 * MIN)); await look(); await wait(300); const [f] = await look(); assert.deepEqual([f.state, f.msat, f.back.block, f.back.now], ['waiting', String(STAKE), 1144, 1006]); assert.equal(s.fed.bal, base);
  const c = await s.open(SEED, null, NODES, disk); assert.deepEqual((await SAID(c)()).map((x) => x.state), ['waiting']);
  s.at(25 * 60 * MIN); const d = await s.open(SEED, null, NODES, disk); await d.pass(); assert.equal(s.fed.bal - base, STAKE); assert.deepEqual((await SAID(d)()).map((x) => [x.state, x.msat]), [['coming', String(STAKE)]]);
});
test('#6892 lost device, the round lost, or collected before the device was: nothing is said, and no row stays', async () => {
  for (const end of [(x) => { x.settle('02' + 'ac'.repeat(32), true); x.at(DAY); }, (x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), false); x.at(DAY); }]) { const { s, disk, base, look } = await lostDevice(end); await look(); await wait(300); assert.deepEqual(await look(), []); assert.equal(s.S.listed, 7, 'it did look'); assert.ok(Object.keys(JSON.parse(disk.getItem(`arena.wallet.earlier.${idOf(SEED).slice(0, 16)}`)).looked).length, 'and knows it is over'); assert.equal(s.fed.bal, base); assert.ok(!disk.keys().some((k) => k.startsWith('arena.wallet.due.'))); }
});
test('#6892 a wallet made a moment ago looks for nothing, and the browser that made the round keeps its own row', async () => {
  const s = scene(), a = await s.open(SEED, { made: Date.now() }); await s.stake(a); assert.deepEqual(await SAID(a)(), []); assert.equal(s.S.listed || 0, 0);
  const t = scene({ network: NETWORK_ID_TESTNET4 }), c = await t.open(); await t.stake(c); t.at(60 * MIN); const b = await t.open(); assert.deepEqual(await SAID(b)(), []); assert.equal(t.S.listed, 7); assert.equal(JSON.parse(t.local.getItem(`arena.wallet.due.${idOf(SEED).slice(0, 16)}.${t.ridHex}.0`)).found, undefined);
});
// kanban #6892: A FOUND ROUND'S CONTRACT IS ONE SEVERAL SEATS HAND, and a row goes only when nothing is left of it
const SETTLES = (at, node) => ({ '/lock-settlement': () => ({ state: 'ACCEPTED', txid: 'ab'.repeat(32), moved: { payouts: [{ kind: 'qualifier', pk: '02' + 'ac'.repeat(32), msat: '190000' }] } }),
  '/identity': (u) => ({ node, sig: '00'.repeat(64), at, atSig: toHex(schnorr.sign(identityBoundDigest(fromHex(u.searchParams.get('nonce')), at), SEATS[0].sk)) }) });
for (const [name, other] of [['one slot and itself', { settlementSlots: 1, nodes: [SEATS[0].pk] }], ['an entry close in a year', { entryCloseMs: BigInt(Date.now() + 365 * DAY), startTimeMs: BigInt(Date.now() + 366 * DAY) }]]) test(`#6892 lost device, a series round, the first seat names ${name}: the win is found and paid`, async () => {
  let first = null; const { s, b, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); first = globalThis.fetch;
    globalThis.fetch = async (url, init) => { const u = new URL(String(url)); if (u.origin !== SEAT1) return first(url, init); if (u.pathname === '/round') { const c = { ...x.contract, ...other }; assert.equal(toHex(roundId(c)), x.ridHex); return new Response(encodeRoundContract(c)); }
      const own = other.settlementSlots && SETTLES(u.host, NODES[0].node)[u.pathname]; return own ? new Response(JSON.stringify(own(u))) : first(url, init); }; }, true);
  await look(); await wait(300); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device, no seat answers the first look: it is made again some minutes later, not six hours', async () => {
  const { s, b, look } = await lostDevice((x) => { x.settle(toHex(refundKeyOf(roundKeyOf(x))), true); x.at(DAY); }); s.S.down = true; await look(); s.S.down = false; s.at(DAY + 2 * MIN); await look(); assert.deepEqual(s.fed.paid, [], 'not at once');
  s.at(DAY + 10 * MIN); await look(); await wait(300); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
});
test('#6892 lost device that had the payout, not yet the stake: the new browser waits for the stake, says so, and has it at the expiry', async () => {
  const { s, disk, look } = await lostDevice((x) => { x.S.settled = [{ kind: 'qualifier', pk: toHex(refundKeyOf(roundKeyOf(x))), msat: String(PAYOUT) }]; x.at(60 * MIN); });
  await look(); await wait(300); const [f] = await look(); assert.deepEqual([f.state, f.msat, f.back.block], ['waiting', String(STAKE), 1144], 'the stake alone, not the payout the other one had');
  const l = await (await s.open(SEED, null, NODES, disk)).ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([l.elsewhere, l.stakeOpen, l.lost, l.paid.payoutMsat], [{ what: 'payout', msat: String(PAYOUT) }, true, false, '0']);
  s.at(3 * DAY); const c = await s.open(SEED, null, NODES, disk); await c.pass(); await wait(300); assert.deepEqual(s.fed.paid, [STAKE]); assert.deepEqual((await SAID(c)()).map((x) => [x.state, x.msat]), [['coming', String(STAKE)]]);
  s.at(3 * DAY + 20 * MIN); await c.pass(); await wait(200); assert.ok(!disk.keys().some((k) => k.startsWith('arena.wallet.due.')), 'then the row goes');
});
test('#6892 lost device that had the payout, and at the first look no seat can say where the stake is locked: the row stays, and the stake comes at its expiry', async () => {
  const { s, disk, look } = await lostDevice((x) => { x.S.settled = [{ kind: 'qualifier', pk: toHex(refundKeyOf(roundKeyOf(x))), msat: String(PAYOUT) }]; x.S.busy = true; x.at(60 * MIN); });
  await look(); await wait(300); assert.ok(disk.keys().some((k) => k.startsWith('arena.wallet.due.')), 'still to be collected'); s.S.busy = false; s.at(3 * DAY); const c = await s.open(SEED, null, NODES, disk); await c.pass(); await wait(300); await c.pass(); assert.deepEqual(s.fed.paid, [STAKE]);
});
