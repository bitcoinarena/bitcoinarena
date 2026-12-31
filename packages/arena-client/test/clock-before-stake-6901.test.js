// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6901: a device whose clock is wrong pays for a run it cannot play. Next Block v15, measured 2026-12-23: 26 s slow and more, the first mark comes later than
// the seats take one (25 s), FORFEIT. The page asks the round's seats for their signed time and locks nothing above the game's limit. The page's own statements of the
// join run here over the client's real ask and check; the seats sign as server.js GET /identity does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as SI from '../src/seat-identity.js';
import { identityAtDigest, identityUrlKey } from '../../arena-protocol/src/identity-proof.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
const SEATS = [1, 2, 3, 4, 5, 6, 7].map((n) => { const sk = new Uint8Array(32).fill(n); return { sk, node: toHex(schnorr.getPublicKey(sk)), origin: `https://node${n}.example`, endpoint: `https://node${n}.example` }; });
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } }, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), GAME = 'ef'.repeat(32);

/** Seven seats on true time; `lies` seat -> the seconds it adds, or 'old' (no time), 'down', 'other' (another seat's key), 'late'. */
const net = (lies = {}, w = { asked: 0 }) => async (u) => {
  w.asked += 1; const url = new URL(u), i = SEATS.findIndex((s) => s.origin === url.origin), how = lies[i], nonce = fromHex(url.searchParams.get('nonce')), asked = url.searchParams.get('url');
  if (how === 'down') throw new TypeError('fetch failed'); if (how === 'late') await sleep(5000); if (how === 'second') await sleep(1000);
  const s = SEATS[how === 'other' ? 0 : i], time = Math.floor(Date.now() / 1000) + (typeof how === 'number' ? how : 0);
  return Response.json({ node: s.node, nonce: toHex(nonce), ...(how === 'old' ? {} : { url: identityUrlKey(asked), time, urlSig: toHex(schnorr.sign(identityAtDigest(nonce, asked, time), s.sk)) }) });
};
const off = (skewMs, lies, more = {}) => SI.seatsClockOff({ hosters: SEATS, verify, fetcher: net(lies), ms: 600, now: () => Date.now() + skewMs, ...more });

test('#6901 the middle of the members\' signed time says how far the device is off, also by hours', async () => {
  for (const s of [0, -26, 26, 7200, -7200]) { const c = await off(s * 1000); assert.ok(Math.abs(c.offMs + s * 1000) <= 600, `${s} s: ${c.offMs}`); assert.equal(c.seats, 5); }
});
test('#6901 two members that lie do not move it, a key counts once and only as itself, and under four voices nothing is known', async () => {
  for (const lies of [{ 0: 500, 1: 500 }, { 5: -500, 6: -500 }]) { const c = await off(0, lies); assert.ok(Math.abs(c.offMs) <= 1600, JSON.stringify(c)); }
  assert.equal(await off(-60000, { 1: 'other', 2: 'other', 3: 'old', 4: 'down' }), null, 'three real voices'); assert.equal((await off(-60000, { 3: 'old', 4: 'down', 5: 'late' })).seats, 4);
  assert.equal(await off(0, {}, { hosters: SEATS.slice(0, 3) }), null); assert.equal(await off(0, {}, { verify: () => false }), null);
});

/** One paid join on a device `skew` ms off. -> { locked, asked, why } */
async function join(skew, { name = 'nextblock', version = 15, lies = {}, fundingMs = 150, known = true } = {}) {
  const w = { locked: 0, asked: 0 }, Clock = class extends Date { static now() { return super.now() + skew; } };
  const round = { gameId: fromHex(GAME), entryCloseMs: BigInt(Date.now() + skew + 600000), federationId: new Uint8Array(32) }, named = { round, roundIdHex: 'ab'.repeat(32), nodes: SEATS.map((s) => s.origin) };
  const window = { ARENA_JOIN: { round: named.roundIdHex, state: 'joining' }, ARENA_CURVE: { verify }, ARENA_GAMES_FULL: [{ id: GAME, name, manifest: { gameName: name, version } }], ARENA_HOSTED_COMMITTEE: async () => SEATS, ARENA_HOSTERS_OF: ({ committee }) => committee };
  const C = { toHex, fromHex, roundPays: () => true, roundKnown: async () => ({ ok: true }), censusConfirmed: () => true,   // kanban #8013: an honest round
    seatsClockOff: known ? (o) => SI.seatsClockOff({ ...o, now: () => Clock.now() }) : undefined, isLateJoinRound: () => false, sharesNeededFor: () => 5, lockLine: () => '',
    lockStake: async () => { w.locked += 1; return { outpoint: { txid: 0, outIdx: 0 }, fields: {}, feeGate: { why: '' } }; } };
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; }; const whoseLock = {};
    const location = { origin: 'https://page.example' };
    ${cut('    const roundKnown = (roundIdHex, round)', '    function prepRound(')}
${cut('    const MARKET_OPEN_ROOM_MS', '    // NOR WHEN NO NODE WILL HOST IT')}
    return (async () => { const thisJoin = window.ARENA_JOIN, reuse = null, stake = {}, claimKey = null, player = { pubkey: 'k' }, signerNodes = null, committedTo = null, namedIn = null, depositEl = null, stageEl = null, marketHere = null, put = { ok: true };
      const press = {}, keptPress = () => null, givenUp = () => false, vault = () => null, noHomeFor = () => null, hosterWord = async () => {}; let stakeLock = null;
      ${PAGE.includes('      askClock(named);\n') ? 'askClock(named);' : ''}
      const funding = new Promise((r) => setTimeout(() => r({}), ${fundingMs}));
      if (reuse) {
      ${cut('          } else try {\n            // THE DEPOSIT ASKED AT THE START OF THE JOIN', '          // AND WHAT THE COLLECT NEEDS AFTER THE WINDOW')} })();`;
  const t0 = performance.now(); await new Function('window', 'ARENACLIENT', 'named', 'Date', 'fetch', 'console', src)(window, C, named, Clock, net(lies, w), { log() {}, warn() {}, error() {} });
  return { ...w, ms: performance.now() - t0, why: window.ARENA_JOIN_REFUSED || null };
}
test('#6901 Next Block on a device 26 s slow, or fast: no stake is locked, and it is said what to do', async () => {
  for (const [s, words] of [[-26, '26 s slow'], [-40, '40 s slow'], [26, '26 s fast'], [600, '10 min fast'], [-7200, '120 min slow']]) { const o = await join(s * 1000); assert.equal(o.locked, 0, `${s} s`); assert.match(o.why, new RegExp(`^Your device’s clock is (${words}|2[567] s (slow|fast)|(39|41) s slow)\\. Set it to automatic, then enter: nothing was paid$`)); }
});
test('#6901 a clock that is right, or a few seconds off, goes in; seats that give no time keep nobody out', async () => {
  for (const s of [0, -8, 8]) assert.deepEqual([(await join(s * 1000)).locked, (await join(s * 1000)).why], [1, null], `${s} s`);
  assert.equal((await join(-40000, { lies: { 0: 'old', 1: 'old', 2: 'down', 3: 'down' } })).locked, 1, 'three voices');
  const other = await join(-40000, { name: 'btc-updown-15m' }); assert.deepEqual([other.locked, other.asked], [1, 0], 'a game with no limit here is not asked about'); assert.equal((await join(-40000, { known: false })).locked, 1, 'an older client library');
});
test('#6901 right before the lock Next Block waits up to 2 s for a time still on its way, then goes on; no wait once it is known, none for another game', async () => {
  const all = (how) => Object.fromEntries(SEATS.map((_, i) => [i, how]));
  const near = await join(-26000, { lies: all('second') }); assert.equal(near.locked, 0, 'the time came after 1 s'); assert.ok(near.ms > 900 && near.ms < 1900, `${Math.round(near.ms)} ms`);
  for (const [skew, how] of [[-26000, 'late'], [0, 'late']]) { const o = await join(skew, { lies: all(how) }); assert.deepEqual([o.locked, o.why], [1, null], how); assert.ok(o.ms > 2000 && o.ms < 2700, `${Math.round(o.ms)} ms`); }
  const none = await join(0, { lies: all('down') }); assert.equal(none.locked, 1); assert.ok(none.ms < 500, `every seat has said no: ${Math.round(none.ms)} ms`);
  const known = await join(0); assert.ok(known.ms < 500, `${Math.round(known.ms)} ms`); const other = await join(0, { name: 'rock-paper-scissors', lies: all('late') }); assert.ok(other.ms < 500, `${Math.round(other.ms)} ms`);
});
test('#6901 Rock Paper Scissors up to version 20: refused above 5 s, either way; version 21 goes by the seats\' time itself', async () => {
  const rps = (skew, version = 20) => join(skew, { name: 'rock-paper-scissors', version });
  for (const s of [-10, -8, 8]) { const o = await rps(s * 1000); assert.equal(o.locked, 0, `${s} s`); assert.match(o.why, /^Your device\u2019s clock is \d+ s (slow|fast)\. Set it to automatic, then enter: nothing was paid$/); }
  for (const s of [-3, 0, 3]) assert.equal((await rps(s * 1000)).locked, 1, `${s} s`); assert.deepEqual([(await rps(-10000, 21)).locked, (await rps(-10000, 21)).asked], [1, 0]);
});

// ---- kanban #7642: before a round is chosen, and before an invoice

/** The page's own reading of the seats' time, on a device `skew` ms off (above 0: fast). `lag` ms each way; `says` seat -> ms it adds, or 'down'. */
function reader(skew, { says = {}, lag = 20, back = lag, seats = 7 } = {}) {
  const w = { asked: 0, skew }, Clock = class extends Date { static now() { return super.now() + w.skew; } }, window = { ARENA_LEDGER_LOBBY: { nodes: SEATS.slice(0, seats).map((s) => s.origin) } };
  const net = async (u) => { w.asked += 1; const how = says[SEATS.findIndex((s) => u.startsWith(s.origin))]; await sleep(lag); if (how === 'down') throw new TypeError('no'); const nowMs = Date.now() + (how || 0); await sleep(back); return Response.json({ nowMs }); };
  new Function('window', 'ARENACLIENT', 'Date', 'fetch', 'console', cut('    const MARKET_OPEN_ROOM_MS', '    // NOR WHEN NO NODE WILL HOST IT'))(window, {}, Clock, net, { log() {} });
  return Object.assign(w, { window, off: (most) => window.ARENA_CLOCK_OFF(most), ask: () => window.ARENA_CLOCK_ASK() });
}
test('#7642 the middle of five seats says how far the clock is off, the same words both ways; within the limit nothing is said', async () => {
  for (const [s, words] of [[40, '40 s fast'], [-40, '40 s slow'], [600, '10 min fast'], [-600, '10 min slow']]) { const r = reader(s * 1000); assert.equal(r.off(10000), null, 'not known yet: nobody waits'); await r.ask(); assert.equal(r.off(10000), `Your device\u2019s clock is ${words}. Set it to automatic, then enter: nothing was paid`); }
  for (const s of [0, 8, -8]) { const r = reader(s * 1000); await r.ask(); assert.equal(r.off(10000), null); }
  const slowLine = reader(0, { lag: 400 }); await slowLine.ask(); assert.equal(slowLine.off(300), null, 'half the round trip is taken off');
});
test('#7642 two seats that are wrong stop nobody whose clock is right, also when they answer first; under five answers of seven nothing is known', async () => {
  for (const says of [{ 0: 600000, 1: 600000 }, { 0: -600000, 1: -600000 }]) { const r = reader(0, { says }); await r.ask(); assert.equal(r.off(10000), null, JSON.stringify(says)); const slow = reader(-40000, { says }); await slow.ask(); assert.match(slow.off(10000), /40 s slow/, 'and hide none that is off'); }
  const four = reader(40000, { says: { 4: 'down', 5: 'down', 6: 'down' } }); await four.ask(); assert.equal(four.off(10000), null); const five = reader(40000, { says: { 5: 'down', 6: 'down' } }); await five.ask(); assert.match(five.off(10000), /40 s fast/);
});
test('#7642 a small network: every seat known must answer, two at least, and one wrong seat stops nobody', async () => {
  for (const seats of [2, 3, 4]) { const r = reader(40000, { seats }); await r.ask(); assert.match(r.off(10000), /40 s fast/, `${seats}`); const lie = reader(0, { seats, says: { 0: 600000 } }); await lie.ask(); assert.equal(lie.off(10000), null, `${seats}, one wrong`); const down = reader(40000, { seats, says: { 0: 'down' } }); await down.ask(); assert.equal(down.off(10000), null); }
  const one = reader(40000, { seats: 1 }); await one.ask(); assert.equal(one.off(10000), null, 'one seat\'s word');
});
test('#7642 a slow line: half the round trip is allowed for, as before the lock; an answer that slept with the device is none', async () => {
  const r = reader(0, { lag: 0, back: 600 }); await r.ask(); assert.equal(r.off(150), null, 'all of it on the way back: 300 ms off by the middle, not for certain');
  const s = reader(0, { lag: 60 }); const asked = s.ask(); await sleep(30); s.skew = 5000; await asked; assert.equal(s.off(0), null); s.skew = 0; assert.equal(s.off(0), null, 'nothing was kept');
});
test('#7642 an answer the page has is used again, not asked again; a clock that was set right is not held to the old one', async () => {
  const r = reader(40000); await Promise.all([r.ask(), r.ask()]); assert.equal(r.asked, 7); await r.ask(); assert.equal(r.asked, 7); assert.ok(r.off(10000)); r.skew = 0; assert.equal(r.off(10000), null, 'set right');
  const none = reader(40000, { seats: 0 }); await none.ask(); assert.equal(none.asked, 0);
});
test('#7642 the limits are today\'s; a deposit is stopped at a minute, in both directions, and waits for no answer it has', async () => {
  const w = reader(0).window; assert.deepEqual([['nextblock', 17], ['rock-paper-scissors', 20], ['rock-paper-scissors', 21], ['btc-updown-15m', 35]].map(([gameName, version]) => w.ARENA_CLOCK_LIMIT({ gameName, version })), [10000, 5000, 0, 0]);
  for (const [s, no] of [[-600, true], [600, true], [40, false], [0, false]]) { const r = reader(s * 1000), why = await r.window.ARENA_CLOCK_DEPOSIT(); assert.equal(!!why, no, `${s} s`); if (no) assert.match(why, /^Your device’s clock is 10 min (slow|fast)\. Set it to automatic, then deposit: nothing was paid$/); const n = r.asked; await r.window.ARENA_CLOCK_DEPOSIT(); assert.equal(r.asked, n); }
  assert.match(PAGE, /if \(window\.ARENA_CLOCK_ASK\) window\.ARENA_CLOCK_ASK\(\);   \/\/ kanban #7642: known before the first tap/);
});
