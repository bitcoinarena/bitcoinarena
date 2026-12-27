// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6981, measured 2026-12-23: one of a federation's two gateway seats was silent for 308 s just after an epoch ended. Four guardians read both
// gateways' Lightning keys and three only one, so the three signed both providers 100,000 sat lower; 4 against 3 of the 5 needed, and no list stood
// for the epoch. Server.js's own gatherLiquidity and getJson over seven guardians, with the day's numbers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonUpTo } from '../src/peer-read.js';
import { world, src, FID, FIRST, E, tipOf, ALL } from './liquidity-guardians-fixture.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // this process names its network (tag-switch.js, kanban #5012)

test('a gateway silent while three guardians read: all seven sign one list, and it stands on every seat', async () => {
  const w = world(); await w.pass(ALL); w.tip = tipOf(E);
  await w.pass([6, 1, 0]); w.silent.add(2); await w.pass([5, 3, 4]); w.silent.clear(); await w.pass([2]);
  const lists = ALL.map(w.signed); console.log(`#6981 signed: ${lists.join(' | ')}`);
  assert.deepEqual(new Set(lists), new Set(['600000 800000']));
  await w.pass(ALL); assert.deepEqual(ALL.map(w.stands), ALL.map(() => true)); assert.match(w.seats[4].said.join('\n'), /1 of a silent gateway's last claim/);
});
test('a guardian that itself restarted has nothing of its own: another seat\'s copy of the signed claim serves', async () => {
  const w = world(); await w.pass(ALL); w.tip = tipOf(E); await w.pass([6]); w.silent.add(2); w.start(w.seats[4]); await w.pass([4]); assert.equal(w.signed(4), '600000 800000');
});
test('a gateway that answers it has no claim any more has none; its old one is not used', async () => {
  const w = world(); await w.pass(ALL); w.tip = tipOf(E); w.gone.add(2); await w.pass([4]); assert.equal(w.signed(4), '500000 700000');
});
test('the age limit: a claim last seen two epochs before is not used, one of the epoch before is', async () => {
  for (const [last, want] of [[E - 1, '600000 800000'], [E - 2, '500000 700000']]) {
    const w = world(); w.tip = tipOf(last); await w.seats[4].pass();
    // only that epoch's reading is held here, and no other seat holds any
    const kept = w.seats[4].seated.get(`${FID}:${last}`); w.start(w.seats[4]); w.seats[4].seated.set(`${FID}:${last}`, kept); w.silent.add(2); w.tip = tipOf(E); await w.pass([4]); assert.equal(w.signed(4), want, `last seen for epoch ${last}`);
  }
});
test('#6978: an old epoch whose gateways are read slowly holds back no list, not that of the next federation either', async () => {
  const w = world(); w.tip = tipOf(E); w.feds = [FIRST, FID]; w.gatewaySeatings.set(`${FIRST}:${E - 2}`, w.gatewaySeatings.get(`${FID}:${E - 2}`));
  let free; w.slow = new Promise((r) => { free = r; }); const s = w.seats[4], pass = s.pass();
  for (let i = 0; i < 2000 && !w.asked; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(w.asked, 'the old epoch is asked for'); const signed = [FIRST, FID].map((f) => s.own.has(`${f}:${E}`)), read = s.seated.has(`${FIRST}:${E - 2}`);
  free(); await pass; assert.deepEqual([signed, read], [[true, true], false], 'both lists are signed while it is still being read');
  assert.ok(s.seated.has(`${FIRST}:${E - 2}`) && s.seated.has(`${FID}:${E - 2}`), 'and the old ones are read after them');
});
test('#6978: the old epochs are read by one pass at a time; the lists do not wait for it', async () => {
  const w = world(); w.tip = tipOf(E); let free; w.slow = new Promise((r) => { free = r; }); const s = w.seats[4], first = s.pass();
  for (let i = 0; i < 2000 && !w.asked; i++) await new Promise((r) => setTimeout(r, 5)); await new Promise((r) => setTimeout(r, 20));
  const asked = w.asked, second = s.pass(); assert.equal(await Promise.race([second.then(() => 'ended'), new Promise((r) => setTimeout(() => r('waits'), 5000))]), 'ended', 'the next pass gathers its lists and ends'); assert.equal(w.asked, asked, 'and asks for no old epoch beside it');
  free(); await first; assert.ok(s.seated.has(`${FID}:${E - 2}`)); w.slow = null; s.seated.delete(`${FID}:${E - 2}`); await s.pass(); assert.ok(s.seated.has(`${FID}:${E - 2}`), 'the pass after that reads them again');
});
test('two passes side by side sign once', async () => {
  const w = world(); w.tip = tipOf(E); const s = w.seats[4], set = s.own.set.bind(s.own); let signed = 0; s.own.set = (k, v) => { signed++; return set(k, v); };
  await Promise.all([s.pass(), s.pass()]); assert.equal(signed, 1);
});
test('the seat\'s own 404 is an answer; a proxy\'s 404 or 502 page and a dead line are silence', async () => {
  const i = src.indexOf('const getJson = async (u, answered = null) =>'), line = src.slice(i, src.indexOf('\n    const gatherLiquidity', i));
  const ask = async (reply) => { let said = false; const f = async () => { if (!reply) throw new Error('dead'); return new Response(reply[1], { status: reply[0] }); }; const j = await new Function('fetch', 'jsonUpTo', 'PEER_LISTING_BYTES', `${line}\nreturn getJson;`)(f, jsonUpTo, 1000)('https://x/', () => { said = true; }); return [j, said]; };
  assert.deepEqual(await ask([200, '{"a":1}']), [{ a: 1 }, true]); assert.deepEqual(await ask([404, '{"ok":false,"why":"this node stands for no gateway seat"}']), [null, true]);
  for (const r of [[404, '<html>not found</html>'], [502, '{"ok":false}'], [200, '<html>'], [200, JSON.stringify({ a: 'x'.repeat(2000) })], null]) assert.deepEqual(await ask(r), [null, false]);
});
