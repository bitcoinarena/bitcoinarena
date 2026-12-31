// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6050, from the TLC trace V06_lock_accepted_25_to_55s of spec/tla/nextblock-round: the join tick of a run played at a node is fixed when the entry
// is made (30 s ahead), and the guardians' acceptance of the stake lock ran behind the entry. A lock accepted 26-29 s after it (devnet 2026-12-21) left the
// hand-over and the game's start ~20 s, one accepted after 40 s left ~10 s: every seat held the stake and signed FORFEIT at the start door.
// The page's own statements are run here, from the lock's record to the join tick, with a fake clock and a lock whose acceptance is late.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as late from '../src/late-join.js';
import { handoffHostedRound } from '../src/handoff.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { START_DEADLINE_TICKS } from '../../arena-protocol/src/constants.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const cut = (from, to, at = 0) => { const a = PAGE.indexOf(from, at); assert.ok(a > 0, `the page has "${from.slice(0, 60)}"`); const b = PAGE.indexOf(to, a); assert.ok(b > a, `and then "${to.slice(0, 60)}"`); return PAGE.slice(a, b); };
const START = 1797753780000, RID = 'ab'.repeat(32), ms = (t) => Number(msForTicks(t).ms);
const roundOf = (protocolVersion = 42) => ({ protocolVersion, seriesId: new Uint8Array(32).fill(7), startTimeMs: BigInt(START), entryCloseMs: BigInt(START + 45000), blockTicks: 4920 });

/** The join from the kept record on: `lockAt` the clock at which the guardians answer, `says` their refusal. -> { refused, joinTick, madeAt, said } */
async function join({ nowMs, lockAt, says = null, round = roundOf(), way = 'run', window: extra = {} }) {
  let clock = nowMs; const waiting = [];
  const go = (to) => { clock = to; for (const w of waiting.splice(0)) if (w.at <= clock) w.go(); else waiting.push(w); };
  const accepted = new Promise((ok, no) => waiting.push({ at: lockAt, go: () => (says ? no(new Error(says)) : ok({ ok: true })) }));
  accepted.catch(() => {});
  // the page's timers run on the fake clock: each one moves it on
  const timer = (f, wait = 0) => { setImmediate(() => { go(clock + Math.max(1, wait)); f(); }); return 0; };
  const J = { round: RID, state: 'joining' }, said = [];
  Object.defineProperty(J, 'lockWait', { get: () => J.w, set: (t) => { J.w = t; if (t) said.push(t); } });
  const w = { ARENA_JOIN: J, ArenaText: { say() {} }, sessionStorage: { getItem: () => null }, ...extra };
  new Function('window', 'ARENACLIENT', cut('    window.ARENA_ENTRY_ENDS = ', '    // and what may be said of them'))(w, { ...late, handoffHostedRound, marketForRound: () => null });
  const src = `const pressed = {}, refuse = (why) => { window.ARENA_JOIN_REFUSED = why; };
${PAGE.includes('async function lockBeforeEntry(') ? cut('    async function lockBeforeEntry(', "    // THE PHRASE'S HIDDEN MOVES") : ''}
    return (async () => { const stageEl = null, back = null, thisJoin = window.ARENA_JOIN, givenUp = () => false;
      ${cut('      const hostedRun = ', '      // WHAT MOVES SATS WAITS FOR THIS')} { ${cut("window.ARENA_SHOW_NOTICE('Browser storage full', 'Your browser\\'s storage is full - your payout for this round", '      const entrySlot =').split('\n').slice(3).join('\n').replace(/\n {6}\} else \{\n[\s\S]*?\n {6}\}\n/, '\n      }\n')}
      const keptEntry = null;
      ${cut('      const HOSTED_JOIN_LEAD_MS', "      if (late.joinTick > 0) console.log(")}
      return late; })();`;
  const quiet = { log() {}, warn() {}, error() {} };
  const FakeDate = class extends Date { static now() { return clock; } };
  const run = new Function('window', 'ARENACLIENT', 'named', 'stakeLock', 'joinAs', 'signerNodes', 'put', 'Date', 'setTimeout', 'console', src);
  const got = await run(w, { ...late, handoffHostedRound }, { round, roundIdHex: RID, nodes: [] }, { accepted }, { way }, { signerNodes: [], agreed: 0 }, { accepted: 7, refused: [] }, FakeDate, timer, quiet);
  return { refused: w.ARENA_JOIN_REFUSED || null, joinTick: got ? got.joinTick : null, madeAt: got ? clock : null, said };
}
const doorOf = (joinTick) => START + ms(joinTick) + ms(START_DEADLINE_TICKS) + 5000;

for (const slow of [29388, 40000]) test(`#6050: a lock accepted after ${slow} ms leaves the hand-over and the game's start their full time`, async () => {
  const nowMs = START - 10000, lockAt = nowMs + slow;
  const got = await join({ nowMs, lockAt });
  assert.equal(got.refused, null);
  const left = doorOf(got.joinTick) - Math.max(got.madeAt, lockAt);
  console.log(`  join tick ${got.joinTick}; from the accepted lock to the door ${Math.round(left / 1000)} s`);
  assert.ok(left >= 45000, `only ${Math.round(left / 1000)} s are left for the hand-over, the game's start and the first mark`);
  if (slow > 5000) assert.ok(got.said.some((t) => /Locking your stake/.test(t)), 'the card says what is waited for');
});

test('#6050: a lock accepted after the round\'s last entry makes no entry, and the player is told where the stake is', async () => {
  const got = await join({ nowMs: START + 10000, lockAt: START + 45000 });
  assert.equal(got.joinTick, null, 'no entry');
  assert.match(got.refused, /comes back to your wallet by itself when its lock expires/); assert.match(got.refused, /next round locks a new stake/);
  // no second stake for the same press: the words are not those the lobby joins again by itself for (kanban #5369)
  const again = /\/before the deposit arrived\|[^/]*\/i/.exec(PAGE); assert.ok(again, 'the lobby\'s own list of refusals it retries');
  assert.equal(new RegExp(again[0].slice(1, -2), 'i').test(got.refused), false);
});

test('#6050: a lock the guardians refuse makes no entry', async () => {
  const got = await join({ nowMs: START - 10000, lockAt: START - 8000, says: 'the guardians did not accept the lock transaction: no' });
  assert.equal(got.joinTick, null); assert.match(got.refused, /not accepted by the guardians/);
});

test('#6050: a round played in this page, a move asked by the game and an order do not wait', async () => {
  const at = { nowMs: START - 60000, lockAt: START - 20000 };
  for (const o of [{ round: roundOf(39) }, { way: 'asked' }, { way: 'move' }, { way: 'pick' }]) {
    const got = await join({ ...at, ...o }); assert.equal(got.refused, null); assert.ok(got.madeAt < START - 50000, 'made at once');
  }
});
