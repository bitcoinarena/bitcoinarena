// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Ruling #6983: a guardian holds its one signature back while a provider of the previous epoch's list has not answered, until 36 blocks after the epoch's
// end; the guardians hand on the providers' signed claims they hold; lists that still differ then: none stands, and nobody signs again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liquidityHoldUntil, liquidityAnswersUntil } from '../../arena-protocol/src/liquidity-seating.js';
import * as LQ from '../../arena-protocol/src/liquidity.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { world, FID, E, ATMS, tipOf, ALL } from './liquidity-guardians-fixture.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

const { bareLiquidityClaim, checkLiquidityClaim, LIQUIDITY_CLAIM_BYTES } = LQ;
const H = (E + 1) * 144 - 1 + 36, BOTH = '600000 800000', SECOND = '- 800000';
/** The epoch before is over, its list stands on every seat; the new epoch has just ended. */
const began = async () => { const w = world(); await w.pass(ALL); await w.pass(ALL); assert.ok(w.seats.every((s) => s.standing.has(`${FID}:${E - 1}`))); w.tip = tipOf(E); return w; };
const lists = (w) => ALL.map(w.signed), once = (w) => assert.deepEqual(w.seats.map((s) => s.signs).filter((n) => n > 1), [], 'no guardian signs twice');

test('the height: the epoch\'s last block and 36', () => { assert.equal(liquidityHoldUntil(E), H); assert.equal(H, 167939); assert.equal(liquidityAnswersUntil(E), H - 6); });
test('a provider restarts while three guardians read: they wait, all seven sign one list before the height, and it stands', async () => {
  const w = await began(); w.mute = (p) => p === 0; await w.pass([5, 3, 4]); assert.deepEqual(lists(w), ALL.map(() => null)); assert.match(w.seats[4].said.join('\n'), /waits: .* signed at height 167939 at the latest/);
  w.mute = () => false; w.tip += 3; await w.pass(ALL); assert.ok(w.tip < H); assert.deepEqual(lists(w), ALL.map(() => BOTH)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('a provider answers four guardians only: its signed claim reaches the other three, all lists hold it', async () => {
  const w = await began(); w.mute = (p, i) => p === 0 && i > 3; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => BOTH)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('a provider silent to all: nobody signs before the height; from it on it is absent on all seven lists, and the list stands', async () => {
  const w = await began(); w.mute = (p) => p === 0; await w.pass(ALL); w.tip = H - 1; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => null));
  w.tip = H; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => SECOND)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('a provider answers one guardian only, ten blocks before the height: it is on all seven lists', async () => {
  const w = await began(); w.mute = (p) => p === 0; await w.pass(ALL); w.mute = (p, i) => p === 0 && i !== 6; w.tip = H - 10; await w.pass(ALL); assert.equal(w.signed(6), BOTH); assert.equal(w.signed(0), null, 'it read before the seventh had the answer');
  w.tip = H - 3; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => BOTH)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('a provider first answers three blocks before the height: absent on all seven, whoever asks', async () => {
  const w = await began(); w.mute = (p) => p === 0; await w.pass(ALL); w.tip = H - 6; await w.pass(ALL); w.mute = () => false; w.tip = H - 3; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => null));
  w.tip = H; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => SECOND)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('its answer at the last height counts; one during which the height passed does not', async () => {
  { const w = await began(); w.tip = H - 6; await w.pass([4]); assert.equal(w.signed(4), BOTH); }
  { const w = await began(); w.tip = H - 6; w.mute = (p) => { if (p === 1) w.tip = H - 5; return false; }; await w.pass([4]); assert.equal(w.signed(4), null); assert.equal(w.seats[4].held.get(E).size, 0); }
});
test('one guardian keeps the answer back. Handed to three at the last block before the height it still reaches all; handed on after four signed, none stands and nobody signs again', async () => {
  const w0 = async () => { const w = await began(); w.mute = (p) => p === 0; await w.pass(ALL); w.late = false; const c = w.offer(0); w.handedOn = (from, to) => (from === 6 && w.late && [1, 2, 3].includes(to) ? [c] : []); return w; };
  { const w = await w0(); w.tip = H - 1; w.late = true; await w.pass([1, 2, 3]); w.tip = H; await w.pass([0, 4, 5, 6]); assert.deepEqual(lists(w), ALL.map(() => BOTH), 'the three hand it on themselves'); once(w); }
  { const w = await w0(); w.tip = H; await w.pass([0, 4, 5, 6]); w.late = true; await w.pass([1, 2, 3]); assert.deepEqual(lists(w), [SECOND, BOTH, BOTH, BOTH, SECOND, SECOND, SECOND]);
    await w.pass(ALL); w.tip += 5; await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => false)); once(w); }
});
test('all guardians restart in the last six blocks: what they held is in their stores, and they sign one list', async () => {
  const w = await began(); w.mute = (p) => p === 0; await w.pass(ALL); w.tip = H - 4; for (const s of w.seats) w.start(s); await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => null));
  for (const s of w.seats) w.start(s); w.tip = H; await w.pass(ALL); assert.deepEqual(lists(w), ALL.map(() => SECOND)); await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); once(w);
});
test('the tip is not read after the answers: they are not taken, and the pass goes on', async () => {
  const w = await began(); let asked = 0; w.noTip = () => ++asked === 2; await w.pass([4]); assert.equal(w.signed(4), null); assert.equal(asked, 2); w.noTip = null; await w.pass([4]); assert.equal(w.signed(4), BOTH);
});
test('no list stood for the epoch before: the one a guardian signed itself says whom it waits for', async () => {
  const w = world(); await w.pass(ALL); for (const s of w.seats) s.standing.clear(); w.tip = tipOf(E); w.mute = (p) => p === 0; await w.pass([4]); assert.equal(w.signed(4), null);
});
test('what holds nothing back: a provider new this epoch, one whose bond is gone, one that says it is none', async () => {
  { const w = world(); w.mute = (p) => p === 0; await w.pass(ALL); await w.pass(ALL); w.tip = tipOf(E); await w.pass([4]); assert.equal(w.signed(4), SECOND, 'new: not on the list before'); }
  { const w = await began(); w.mute = (p) => p === 0; w.entries = w.all.slice(1); await w.pass([4]); assert.equal(w.signed(4), SECOND, 'no bond in the census'); }
  { const w = await began(); w.offer = ((offer) => (p, ...a) => (p === 0 ? null : offer(p, ...a)))(w.offer); await w.pass([4]); assert.equal(w.signed(4), SECOND, 'it answers that it is none'); }
});
test('what is handed on counts only as the provider signed it, for this epoch; the newest of two', async () => {
  const cases = (w) => { const good = w.offer(0, ATMS + 5); return [['changed', [{ ...good, freeSats: '9000000' }], null], ['of before the epoch', [w.offer(0, ATMS - 7200000)], null], ['no claim at all', [null, 7, { node: w.seats[0].hex, atMs: { toString: 1 } }], null], ['two hours and more ahead', [w.offer(0, Date.now() + 7500000)], null], ['good', [good], BOTH],
    ['two', [w.offer(0, ATMS + 9), w.offer(0, ATMS + 1, 900000)], BOTH]]; };
  for (let i = 0; i < 6; i++) { const w = await began(); w.mute = (p) => p === 0; const [what, claims, want] = cases(w)[i]; w.handedOn = (from) => (from === 6 ? claims : []); await w.pass([4]); assert.equal(w.signed(4), want, what); }
});
test('the epoch\'s time is not read: no claim is taken from another guardian in that pass', async () => {
  const w = await began(); w.mute = (p, i) => p === 0 && i === 4; await w.pass([6]); w.noTime = true; await w.pass([4]); assert.equal(w.signed(4), null); w.noTime = false; await w.pass([4]); assert.equal(w.signed(4), BOTH);
});
test('a claim is kept and handed on with its signed fields only, and not over its size', async () => {
  const w = await began(); w.extra = { more: 'x'.repeat(3000000) }; await w.pass([4]); assert.equal(w.signed(4), BOTH, 'the claim itself stands');
  const kept = w.seats[4].held.get(E).get(w.seats[0].hex); assert.equal(kept.more, undefined); assert.ok(JSON.stringify([...w.seats[4].held.get(E).values()]).length < 4000);
  const verify = (s, m, k) => schnorr.verify(s, m, k), c = w.offer(0); assert.deepEqual(bareLiquidityClaim(c), c, 'a claim as signed is unchanged'); assert.equal(checkLiquidityClaim(bareLiquidityClaim({ ...c, more: 1, channels: c.channels.map((x) => ({ ...x, note: 'y' })) }), verify).ok, true);
  for (const bad of [null, 7, 'x', [], {}, { ...c, atMs: { toString: 1 } }, { ...c, channels: [null] }, { ...c, channels: {} , funds: 3 }, { ...c, lightningAddr: 'a'.repeat(LIQUIDITY_CLAIM_BYTES) }]) { const b = bareLiquidityClaim(bad); assert.ok(b === null || !checkLiquidityClaim(b, verify).ok, JSON.stringify(bad).slice(0, 60)); }
});
