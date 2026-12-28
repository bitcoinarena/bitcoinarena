// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6998: Up or Down 33 and 35 judge by the device's clock. On a clock that is wrong the page refuses before the lock what the seats would refuse after it,
// says that the clock is the cause, and signs an order's end on the seats' clock. The page's own statements run here, for six clocks.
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
  const C = { marketForRound: () => ({ periodMs: BigInt(period) }), toHex: () => 'aa', fromHex: () => new Uint8Array(32), isLateJoinRound: () => false, sharesNeededFor: () => 5, lockLine: () => '',
    lockStake: async () => { w.locked += 1; w.lockedAt = now - OPEN; return { outpoint: { txid: 0, outIdx: 0 }, fields: {}, feeGate: { why: '' } }; } };
  const fetch = async (u, o = {}) => { w.asked += 1; if (!seatsSay) throw new Error('down'); if (silent.some((n) => u.startsWith(n + '/'))) return new Promise((_, no) => { const end = setTimeout(() => no(new Error('no answer')), 1500); if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(end); no(new Error('aborted')); }); }); return Response.json({ nowMs: now, wants: {} }); };
  const src = `${PAGE.includes('const MARKET_OPEN_ROOM_MS') ? cut('    const MARKET_OPEN_ROOM_MS', '    // NOR WHEN NO NODE WILL HOST IT') : ''}
    return (async () => { const pays = true, thisJoin = window.ARENA_JOIN, reuse = null, stake = {}, claimKey = null, player = { pubkey: 'k' }, signerNodes = null, committedTo = null, namedIn = null, depositEl = null, stageEl = null;
      const press = { chosen: { limitPrice: 60000 } }, keptPress = () => null, newStake = true, givenUp = () => false, vault = () => null, noHomeFor = () => null, hosterWord = async () => {}; let stakeLock = null;
      ${cut('      const marketHere = (() => {', '      // AN ORDER\'S OWN AMOUNT')}
      const put = { ok: true, seatCloseAtMs: ${handoutSays} ? Number(named.round.entryCloseMs) + (Date.now() - seatsNow()) : null }, funding = fund();
      if (reuse) {
      ${cut('          } else try {\n            // THE DEPOSIT ASKED AT THE START OF THE JOIN', '          // AND WHAT THE COLLECT NEEDS AFTER THE WINDOW')} })();`;
  await new Function('window', 'ARENACLIENT', 'named', 'Date', 'fetch', 'console', 'fund', 'seatsNow', src)(window, C, named, Clock, fetch, { log() {}, warn() {}, error() {} }, async () => { w.funded += 1; now += fundingMs; return {}; }, () => now);
  return { ...w, why: window.ARENA_JOIN_REFUSED || null, named, seatsNow: now };
}

/** The entry's signed end, by the page's own two statements: counted again when the entry is made, then as the entry carries it. */
function signedEnd({ skew, seatsNow, named, life = 60000, asked = true }) {
  const window = {}; new Function('window', cut('    window.ARENA_ORDER_EXPIRY_AT = ', '\n    };') + '\n    };')(window);
  const device = seatsNow + skew, chosen = { limitPrice: 60000, orderExpiryMs: asked ? device + life : 0, orderLifeMs: asked ? life : 0 };
  chosen.orderExpiryMs = window.ARENA_ORDER_EXPIRY_AT(chosen, device);
  const line = cut('        const orderExpiryMs = BigInt(chosen.orderExpiryMs || 0)', '\n');   // kanban #7803: the end is filled in after the lock, a line of its own
  return new Function('chosen', 'named', `${line}\nreturn orderExpiryMs;`)(chosen, named);
}

const CLOCKS = [['30 s', 'ahead', 30000], ['30 s', 'behind', -30000], ['2 min', 'ahead', 120000], ['2 min', 'behind', -120000], ['10 min', 'ahead', 600000], ['10 min', 'behind', -600000]];
for (const [by, way, skew] of CLOCKS) {
  const said = new RegExp(`^Your device’s clock is ${by} ${way === 'ahead' ? 'fast' : 'slow'}\\. `);
  test(`#6998 a device ${by} ${way}, the window open by the seats: the order is locked and its 60 s end on the seats' clock`, async () => {
    const o = await order(300000, { skew });
    assert.deepEqual([o.locked, o.why], [1, null]);
    assert.equal(Number(signedEnd({ skew, seatsNow: o.seatsNow, named: o.named })), o.seatsNow + 60000, 'a seat takes it, and it rests its 60 s');
    assert.equal(signedEnd({ skew, seatsNow: o.seatsNow, named: o.named, asked: false }), 0n, 'until the market closes stays so');
  });
  test(`#6998 a device ${by} ${way}, the market not open yet by the seats: nothing is locked, and the clock is named`, async () => {
    const o = await order(-15000, { skew });
    assert.equal(o.locked, 0);
    assert.match(o.why, said); assert.match(o.why, /The market opens in 17 s\. Nothing was placed/);
  });
  test(`#6998 a device ${by} ${way}, the window closed by the seats: nothing is locked`, async () => {
    const o = await order(PERIOD + 5000, { skew });
    assert.equal(o.locked, 0); assert.match(o.why, /close/);
    if (way === 'behind') { assert.match(o.why, said); assert.match(o.why, /Nothing was placed/); }   // ahead: the page's older look by the device says it first
  });
}
test('#6998 a device 10 min fast, 400 s into the window by the seats: the order is locked - the older look by the device does not refuse it', async () => {
  const o = await order(400000, { skew: 600000 });   // by the device the window closed 100 s ago
  assert.deepEqual([o.locked, o.why], [1, null]);
  const none = await order(400000, { skew: 600000, handoutSays: false });
  assert.equal(none.locked, 0, 'no seat said its close: the device\'s own, as before');
});

test('#6998 a retry with the lock already made, or a handout without a close: the seats are asked, and the order\'s end is on their clock', async () => {
  const line = cut('        if (chosen.limitPrice && Number(chosen.orderExpiryMs) > 0 && named.seatsAheadMs === undefined)', '\n');
  const Ahead = Object.getPrototypeOf(async () => {}).constructor, ask = async (named, ahead) => { await new Ahead('chosen', 'named', 'seatsAheadMs', line)({ limitPrice: 60000, orderExpiryMs: 1 }, named, async () => ahead); return named.seatsAheadMs; };
  assert.equal(await ask({ nodes: [] }, -120000.4), -120000);
  assert.equal(await ask({ nodes: [] }, null), undefined, 'no seat said a time: nothing is moved');
  assert.equal(await ask({ nodes: [], seatsAheadMs: 7 }, 99), 7, 'the handout\'s word stands');
});

test('#6998 a right clock: the words and the signed end as before, and no seat time, no shift', async () => {
  const o = await order(-15000); assert.match(o.why, /^The market opens in 17 s\. Nothing was placed, so buy again then$/);
  const open = await order(300000, { handoutSays: false, skew: -120000 }), device = open.seatsNow - 120000;
  assert.equal(Number(signedEnd({ skew: -120000, seatsNow: open.seatsNow, named: open.named })), device + 60000);
});
