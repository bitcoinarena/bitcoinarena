// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5990, devnet 2026-12-23: Up or Down's tile tapped 18 s before a window opened that market; the page locked the stake 12 s before the opening and all
// seven seats refused the order. Nothing is locked, moved or dealt before the seats take it. The page's own statements of the join run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const OPEN = Date.parse('2026-12-23T02:30:00Z'), PERIOD = 900000;

/** One order's join at `at` ms from the opening by the seats' clock, on a device whose clock is `skew` ms off. -> { locked, funded, why } */
async function order(at, { skew = 0, seatsSay = true, handoutSays = true, period = PERIOD, fundingMs = 0, nodes = ['https://s1', 'https://s2', 'https://s3'], silent = [], seen = null } = {}) {
  const w = { locked: 0, funded: 0, asked: 0 }; let now = OPEN + at; const Clock = class extends Date { static now() { return now + skew; } };
  const round = { entryCloseMs: BigInt(OPEN + PERIOD), federationId: new Uint8Array(32) }, named = { round, roundIdHex: 'ab'.repeat(32), nodes };
  const window = { ARENA_JOIN: { round: named.roundIdHex, state: 'joining' }, ...(seen ? { ARENA_LOCK_MS_SEEN: seen } : {}) };
  const C = { roundPays: () => true, roundKnown: async () => ({ ok: true }), censusConfirmed: () => true,   // kanban #8013: an honest round
    marketForRound: () => ({ periodMs: BigInt(period) }), toHex: () => 'aa', fromHex: () => new Uint8Array(32), isLateJoinRound: () => false, sharesNeededFor: () => 5, lockLine: () => '',
    lockStake: async () => { w.locked += 1; w.lockedAt = now - OPEN; return { outpoint: { txid: 0, outIdx: 0 }, fields: {}, feeGate: { why: '' } }; } };
  const fetch = async (u, o = {}) => { w.asked += 1; if (!seatsSay) throw new Error('down'); if (silent.some((n) => u.startsWith(n + '/'))) return new Promise((_, no) => { const end = setTimeout(() => no(new Error('no answer')), 1500); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(end); no(new Error('aborted')); }); }); return Response.json({ nowMs: now, wants: {} }); };
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; }; const whoseLock = {};
    const location = { origin: 'https://page.example' };
    ${cut('    const roundKnown = (roundIdHex, round)', '    function prepRound(')}
${PAGE.includes('const MARKET_OPEN_ROOM_MS') ? cut('    const MARKET_OPEN_ROOM_MS', '    // NOR WHEN NO NODE WILL HOST IT') : ''}
    return (async () => { const pays = true, thisJoin = window.ARENA_JOIN, reuse = null, stake = {}, claimKey = null, player = { pubkey: 'k' }, signerNodes = null, committedTo = null, namedIn = null, depositEl = null, stageEl = null;
      const press = { chosen: { limitPrice: 60000 } }, keptPress = () => null, newStake = true, givenUp = () => false, vault = () => null, noHomeFor = () => null, hosterWord = async () => {}; let stakeLock = null;
      ${cut('      const marketHere = (() => {', '      // AN ORDER\'S OWN AMOUNT')}
      const put = { ok: true, seatCloseAtMs: ${handoutSays} ? Number(named.round.entryCloseMs) + (Date.now() - seatsNow()) : null }, funding = fund();
      if (reuse) {
      ${cut('          } else try {\n            // THE DEPOSIT ASKED AT THE START OF THE JOIN', '          // AND WHAT THE COLLECT NEEDS AFTER THE WINDOW')} })();`;
  await new Function('window', 'ARENACLIENT', 'named', 'Date', 'fetch', 'console', 'fund', 'seatsNow', src)(window, C, named, Clock, fetch, { log() {}, warn() {}, error() {} }, async () => { w.funded += 1; now += fundingMs; return {}; }, () => now);
  return { ...w, why: window.ARENA_JOIN_REFUSED || null };
}

test('the live case: the order goes out 15 s before the opening - nothing is funded or locked, and it is said when the market opens', async () => {
  for (const at of [-18000, -15000, -12000, -1000]) { const o = await order(at); assert.deepEqual([o.locked, o.funded], [0, 0], `${at} ms`); assert.match(o.why, /^The market opens in \d+ s\. Nothing was placed, so buy again then$/); }
  assert.match((await order(-15000)).why, /in 17 s/); assert.match((await order(-600000)).why, /in 11 min/);
});
test('once it is open the order goes in, and in the middle of the window no seat is asked for the time', async () => {
  const o = await order(3000); assert.deepEqual([o.locked, o.why], [1, null]); const mid = await order(300000); assert.deepEqual([mid.locked, mid.asked], [1, 0]);
  assert.equal((await order(-15000, { period: 0 })).locked, 1, 'a market without windows is open');
});
test('the seats\' time counts, not the device\'s: a clock a minute fast locks nothing before the opening, one five minutes slow keeps nobody out', async () => {
  for (const skew of [30000, 60000, 600000]) { const o = await order(-15000, { skew }); assert.equal(o.locked, 0, `${skew} ms fast`); assert.match(o.why, /opens in 17 s/); }
  assert.equal((await order(-15000, { skew: 3600000 })).locked, 0, 'an hour fast'); assert.equal((await order(20000, { skew: -300000 })).locked, 1); assert.equal((await order(-15000, { skew: -300000 })).locked, 0);
});
test('the last look before the lock stands alone: seats that did not say the time at first said their close with the handout', async () => {
  const o = await order(-15000, { skew: 60000, seatsSay: false }); assert.deepEqual([o.locked, o.funded], [0, 1]); assert.match(o.why, /opens in 17 s/);
  const none = await order(-15000, { seatsSay: false, handoutSays: false }); assert.equal(none.locked, 0, 'no seat says a time: the device\'s own'); assert.match(none.why, /^The market opens in 17 s by this device\u2019s clock, and no node said its own time\. Nothing was placed/);
});
test('#6902 the window closes while the money is on its way: nothing is locked that the seats would not take', async () => {
  const close = (left, fundingMs, more = {}) => order(PERIOD - left, { fundingMs, ...more });
  for (const ms of [16000, 25000, 29000, 31000]) { const o = await close(20000, ms); assert.equal(o.locked, 0, `funding ${ms} ms`); assert.match(o.why, ms < 30000 ? /^The market is about to close\. Nothing was placed$/ : /close/); }
  const ok = await close(20000, 13000); assert.deepEqual([ok.locked, ok.why], [1, null], '7 s are left');
  assert.equal((await close(20000, 13000, { seen: [{ ms: 8000, at: 0 }] })).locked, 0, 'the last lock here took 8 s');
  for (const skew of [-60000, 5000]) assert.equal((await close(20000, 25000, { skew })).locked, 0, `device ${skew} ms off`);
  assert.equal((await close(20000, 25000, { period: 0 })).locked, 0, 'a market without windows closes too'); assert.equal((await close(20000, 25000, { handoutSays: false })).locked, 0, 'no seat said its close: the device\'s own');
});
test('#6902 five nodes are enough for the time: one that never answers is not waited for', async () => {
  const nodes = Array.from({ length: 14 }, (_, i) => `https://s${i}.example`), t0 = performance.now(), o = await order(20000, { nodes, silent: nodes.slice(5) });
  assert.equal(o.locked, 1); assert.ok(performance.now() - t0 < 500, `${Math.round(performance.now() - t0)} ms`);
});
