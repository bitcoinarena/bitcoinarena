// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8009: whoever is too late for a paid round without late entry pays nothing. The page's own lines before the lock and before the stake is confirmed run here; the wallet is a stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tooLateBeforeLock, handoffEntersInGame, hostedEntryLead } from '../src/handoff.js';
import { RPS_TICKS } from '../../arena-node/src/duty-poster.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to) => { const a = PAGE.indexOf(from); assert.ok(a > 0, from); const b = PAGE.indexOf(to, a); assert.ok(b > a, to); return PAGE.slice(a, b); };
// from "still that table" to the lock: every look that stands between them, then the call that spends the stake
// and the same with the join's own catch, which says why
const WITH_CATCH = cut('{ const t = window.ARENA_STAKE_TABLE,', '// AND WHAT THE COLLECT NEEDS');
const BEFORE_LOCK = cut('{ const t = window.ARENA_STAKE_TABLE,', '// THE ROUND IS SHOWN LOADED HERE');
const CONFIRM = cut("const sats = confirmRoundStakeSats(req.round); if (sats === null)", 'const fit = window.ARENA_PAID_PICK');
const ARENACLIENT = { tooLateBeforeLock, toHex, roundPays: () => false, censusConfirmed: () => true, loadsFirst: null, hostedEntryLead: null };

const WORDS = 'this round closes too soon to start in it. Nothing was paid; play the next one';
const AT_LOCK = 'this round closes too soon to start in it. Nothing was staked, your sats stay in your wallet; play the next one';
const GAME = new Uint8Array(32).fill(7), RUN = { id: toHex(GAME), manifest: { duty: [] } }, DAY = { id: toHex(GAME), manifest: { duty: [{ kind: 4 }] } };
const contract = (inMs, more = {}) => { const start = BigInt(Date.now()) + BigInt(inMs); return { gameId: GAME, stakeMsat: 100000n, startTimeMs: start, entryCloseMs: start + 3000n, simCoreHash: new Uint8Array(32).fill(1), ...more }; };
const lateJoin = (inMs) => { const c = contract(inMs, { seriesId: new Uint8Array(32).fill(2) }); c.entryCloseMs = c.startTimeMs + 45000n; return c; };

/** The page before the lock -> { locked, why } */
function lock(round, { games = [RUN], begun = false, tried = false, marketHere = null } = {}) {
  let locked = 0;
  const window = { ARENA_GAMES_FULL: games, ARENA_ROUND_BEGUN: () => begun, ARENA_ROUND_TRIED: () => tried, ARENA_PAID_WORDS: () => 'Nothing was paid' };
  const named = { round, roundIdHex: 'ab'.repeat(32) };
  const run = new Function('window', 'ARENACLIENT', 'named', 'marketHere', 'givenUp', 'notKnown', 'thisJoin', 'lockStake', `${BEFORE_LOCK}\nlockStake();`);
  try { run(window, ARENACLIENT, named, marketHere, () => false, (why) => Object.assign(new Error(why), { notKnown: true }), null, () => { locked++; }); } catch (e) { return { locked, why: e.message, free: !!e.notKnown }; }
  return { locked, why: null };
}
/** The confirmation's refusal before the stake -> words or null */
function confirm(c, { games = [RUN], begun = false } = {}) {
  const window = { ARENA_GAMES_FULL: games, ARENA_ROUND_BEGUN: () => begun, ARENA_ROUND_TRIED: () => false, ARENA_PAID_WORDS: () => 'Nothing was paid', ARENA_LOBBY_ROWS: [{ id: 'r', contract: c, entryCloseMs: Number(c.entryCloseMs) }] };
  return new Function('window', 'ARENACLIENT', 'req', 'confirmRoundStakeSats', `${CONFIRM}\nreturn null;`)(window, ARENACLIENT, { round: 'r', stake: 100 }, () => 100);
}

test('#8009: a tap 20 s before the start of a round without late entry locks nothing and says so', () => {
  assert.deepEqual(lock(contract(20000)), { locked: 0, why: AT_LOCK, free: true });
  assert.equal(confirm(contract(20000)), WORDS);
  assert.match(lock(contract(20000), { tried: true }).why, /No new stake was made\. If your earlier stake/);   // an invoice may have been paid just now
});
test('#8009: in time, late join, day round, unknown game, free round, market and a lock that exists go on', () => {
  const on = (round, o) => { assert.deepEqual(lock(round, o), { locked: 1, why: null }); };
  on(contract(60000)); assert.equal(confirm(contract(60000)), null);
  on(lateJoin(20000)); assert.equal(confirm(lateJoin(20000)), null);
  const day = contract(-5 * 3600000, { entryCloseMs: BigInt(Date.now() + 3600000) });
  on(day, { games: [DAY] }); assert.equal(confirm(day, { games: [DAY] }), null);
  on(contract(20000), { games: [] }); assert.equal(confirm(contract(20000), { games: [] }), null);
  on(contract(20000), { games: [{ id: toHex(GAME) }] });
  on(contract(20000, { stakeMsat: 0n }));
  on(contract(20000, { simCoreHash: new Uint8Array(32) })); on(contract(20000), { marketHere: {} });
  on(contract(20000), { begun: true }); assert.equal(confirm(contract(20000), { begun: true }), null);
});
test('#8009: the player reads exactly these words, and the next tap is free at once', async () => {
  let locked = 0;
  const window = { ARENA_GAMES_FULL: [RUN], ARENA_ROUND_BEGUN: () => false, ARENA_ROUND_TRIED: () => false, ARENA_PAID_WORDS: () => 'Nothing was paid', ARENA_ORDER_BUSY_UNTIL: Date.now() + 60000 };
  const named = { round: contract(20000), roundIdHex: 'ab'.repeat(32) };
  const AsyncFunction = (async () => {}).constructor;
  await new AsyncFunction('window', 'ARENACLIENT', 'named', 'marketHere', 'givenUp', 'notKnown', 'thisJoin', 'refuse', 'noHomeFor', 'clockWrong', 'console', `try {\n${WITH_CATCH}`)(window,
    { ...ARENACLIENT, lockStake: async () => { locked++; } }, named, null, () => false, (why) => Object.assign(new Error(why), { notKnown: true }), null, (why) => { window.ARENA_JOIN_REFUSED = why; }, () => null, () => null, { log: () => {}, error: () => {} });
  assert.equal(locked, 0);
  assert.equal(window.ARENA_JOIN_REFUSED, AT_LOCK);
  assert.equal(window.ARENA_ORDER_BUSY_UNTIL, 0);
});
test('#8009: a start already past is too late', () => {
  assert.equal(lock(contract(-60000)).locked, 0);
});
test('#8009: a paid head-to-head table takes a move until its own end: nothing of it is driven from the start', () => {
  const RPS = { id: toHex(GAME), manifest: { resultType: 3, duty: [{ kind: 2 }] } };
  // a table of the grid: closes at its start, its core named, its reveal window as the poster writes it
  const table = (inMs) => { const c = contract(inMs, { ...RPS_TICKS, seriesId: new Uint8Array(32).fill(3) }); c.entryCloseMs = c.startTimeMs; return c; };
  assert.ok(handoffEntersInGame(RPS.manifest)); assert.equal(startDeadlineOf(table(0)), 150); assert.equal(hostedEntryLead({ stakeSats: 100, headToHead: true }), 0);
  for (const s of [40, 30, 20, 12, 6]) { assert.deepEqual(lock(table(s * 1000), { games: [RPS] }), { locked: 1, why: null }, `${s} s`); assert.equal(confirm(table(s * 1000), { games: [RPS] }), null, `${s} s`); }
});
