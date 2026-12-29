// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CASE OF watch-fails*.test.js OR close-fails*.test.js IN A PROCESS OF ITS OWN (kanban #6116, #6124): `node watch-fails-child.js <case>`. No test runner is here, whose
// handler would hold a rejected promise: what the seat leaves unhandled ends this process, as it ends a seat's. The last line is `RESULT {json}`.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { resultFinality } from '../src/finality.js';
import { b32, wait, say as tell, WINNER, LOSER } from './window-fixture.js';
import { holdClock, releaseClock, skipTo } from './test-clock.js';
import { once, money, asked, inPass, passes, answers, nothing, until, forfeitReopened, pushFinal, paidFinal, closesOf } from './close-leaves-pass-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { seven, signRun } from './no-quorum-fixture.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const LOCKED = 'database is locked';
Error.stackTraceLimit = 40;
const errors = [];
const say = console.error;
console.error = (...a) => { errors.push(a.join(' ')); say(...a); };
/** `method` of every store throws where `at(frames)` says so, `times` times for each store. Returns the passes it threw in. */
function failRead(method, at, times = 1) {
  const real = Round.prototype[method];
  const left = new Map(), threwIn = [];
  Round.prototype[method] = function (...args) {
    const n = left.get(this) ?? times;
    if (n > 0 && at(new Error().stack.split('\n').slice(2).map((l) => l.trim()), args)) {
      left.set(this, n - 1);
      threwIn.push(passes);
      throw new Error(LOCKED);
    }
    return real.apply(this, args);
  };
  threwIn.heal = () => { Round.prototype[method] = real; };
  return threwIn;
}
/** Every store call of one seat goes through `fault(stack, name)` first: what it returns is thrown. The clock is no store read. */
function onStore(d, fault) {
  const names = new Set();
  for (let p = d.round; p && p !== Object.prototype; p = Object.getPrototypeOf(p))
    for (const n of Object.getOwnPropertyNames(p))
      if (n !== 'constructor' && n !== 'now' && typeof Object.getOwnPropertyDescriptor(p, n).value === 'function') names.add(n);
  for (const n of names) {
    const real = d.round[n];
    d.round[n] = function (...args) {
      const e = fault(new Error().stack, n);
      if (e) throw e;
      return real.apply(this, args);
    };
  }
}
const from = (fn) => (stack) => new RegExp(`at (async )?([\\w$]+\\.)?${fn} \\(`).test(stack);
const locked = () => new Error(LOCKED);
const saidLocked = () => errors.filter((l) => l.includes(LOCKED)).length;
const has = (frames, name) => frames.some((f) => f.startsWith(`at ${name} `));
const top = (name) => (frames) => frames[0].startsWith(`at ${name} `);
const nth = (n, at) => { let seen = 0; return (...a) => at(...a) && ++seen === n; };

// ---- a store read of the pass fails, over a walk-away round reopened hours later: ruled VOID here, asked for on every pass
const after = [];
const t = { after: (fn) => after.push(fn) };
const inWatch = (frames) => has(frames, 'ticked');
const READS = {
  watchNoQuorum: ['entriesOf', top('watchNoQuorum')],
  notFinalYet: ['noQuorum', (f) => inWatch(f) && has(f, 'notFinalYet')],
  postingShort: ['noQuorum', (f) => inWatch(f) && has(f, 'postingShort')],
  'moved, before the close': ['noQuorum', (f) => inWatch(f) && has(f, 'moved')],
  'moved, after the peers were asked': ['noQuorum', (() => {
    let pass, seen = new Set();
    return (f) => {
      if (!inWatch(f) || !has(f, 'moved')) return false;
      if (pass !== passes) { pass = passes; seen = new Set(); }
      const from = f.find((l) => l.startsWith('at ticked '));
      seen.add(from);
      return seen.size === 2;
    };
  })()],
  'decidedHere, one run after the other': ['noQuorum', (f) => top('decidedHere')(f) && f[1].startsWith('at ticked ')],
};
/** One read of the watch fails; the watch goes on, and the FINAL that comes later is paid. */
async function onePassFails(method, at) {
  const w = await forfeitReopened(t, { third: true });
  await wait(1200);
  const threwIn = failRead(method, at);
  assert.ok(await until(() => threwIn.length, 5000), 'the read failed');
  const from = threwIn[0];
  const goesOn = await until(() => passes > from + 2, 3000);
  await pushFinal(w, w.eids[0]);
  return { goesOn, paid: await until(() => !!paidFinal(w, w.eids[0]), 4000), said: errors.filter((e) => e.includes(LOCKED)).length };
}

const CASES = Object.fromEntries(Object.entries(READS).map(([name, [method, at]]) => [name, () => onePassFails(method, at)]));

/** The runs are all FINAL when the read fails: the pass that would have closed on it, or ended the watch. */
CASES['moved, on a round that is FINAL'] = async () => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1200);
  let threwIn = [];
  await new Promise((done) => { once.between = async () => {
    await pushFinal(w, w.eids[0]);
    threwIn = failRead('noQuorum', (f) => inWatch(f) && has(f, 'moved'));
    done();
  }; });
  const paid = await until(() => !!paidFinal(w, w.eids[0]), 4000);
  return { goesOn: threwIn.length === 1 && passes > threwIn[0], paid, said: errors.filter((e) => e.includes(LOCKED)).length };
};

/** Results no gather agreed on yet: `short` asks decidedHere of the run on every pass. `agree()` lets the gathers through. */
async function reopenedUnagreed() {
  const w = await forfeitReopened(t, { third: true });
  const real = Verifier.prototype.gather;
  let agreed = false;
  Verifier.prototype.gather = function (...args) { return agreed ? real.apply(this, args) : Promise.resolve({ ok: false, why: 'no peer answered', entryId: args[1] }); };
  await w.restartA();
  await wait(1200);
  return { w, agree: () => { agreed = true; } };
}
CASES['decidedHere, the runs short of a quorum'] = async () => {
  const { w, agree } = await reopenedUnagreed();
  const threwIn = failRead('noQuorum', (f) => top('decidedHere')(f) && f.some((l) => l.startsWith('at Array.filter')) && !has(f, 'notFinalYet'));
  assert.ok(await until(() => threwIn.length, 5000), 'the read failed');
  const goesOn = await until(() => passes > threwIn[0] + 2, 3000);
  agree();
  await pushFinal(w, w.eids[0]);
  return { goesOn, paid: await until(() => !!paidFinal(w, w.eids[0]), 4000), said: errors.filter((e) => e.includes(LOCKED)).length };
};
/** The quorum is gathered in the pass that fails, for a run already FINAL at the last close: nothing else would call for the close. */
CASES['a quorum gathered in the pass that fails'] = async () => {
  const { w, agree } = await reopenedUnagreed();
  await pushFinal(w, w.eids[0]);
  const read = () => money.some((m) => m.text.includes(toHex(w.rid).slice(0, 8)) && m.text.includes('agreed=n live=FINAL'));
  assert.ok(await until(read, 5000), 'a close read it FINAL and not agreed');
  await wait(600);
  assert.equal(paidFinal(w, w.eids[0]), undefined);
  const threwIn = failRead('noQuorum', (f) => top('decidedHere')(f) && f[1].startsWith('at ticked '));
  agree();
  const paid = await until(() => !!paidFinal(w, w.eids[0]), 4000);
  return { goesOn: threwIn.length === 1 && passes > threwIn[0], paid, said: errors.filter((e) => e.includes(LOCKED)).length };
};
/** The re-run watch of an entry with no quorum here, which alone asks its peers: the read it starts with fails. */
CASES['the start of an entry\'s re-run watch'] = async () => {
  const threwIn = failRead('get', (f) => top('watchRerun')(f) && has(f, 'watchNoQuorum'));
  const { w } = await reopenedUnagreed();
  assert.ok(await until(() => threwIn.length === 1, 5000), 'the read failed');
  return { goesOn: passes > threwIn[0], asks: asked.some((q) => q.pass > threwIn[0] && q.url === w.at('reruns', w.eids[0])), said: errors.filter((e) => e.includes(LOCKED)).length };
};

/** A run signed by the watch's own retry, and the write of its hold fails: the run is still gathered and paid. */
CASES['the hold of a run signed late'] = async () => {
  const w = await forfeitReopened(t, { third: true });
  const [eid] = w.eids;
  const { db, pubkey } = w.a.round;
  const mine = db.prepare('SELECT * FROM results WHERE entry_id = ? AND node_pubkey = ?').get(eid, pubkey);
  const entry = w.a.round.entriesOf(w.rid)[0].entry;
  db.prepare('DELETE FROM results WHERE entry_id = ? AND node_pubkey = ?').run(eid, pubkey);
  const { settleRound, retryClose } = Verifier.prototype;
  Verifier.prototype.settleRound = async () => ({ replayed: [{ entryId: eid, stored: false, why: 'waiting on 1 signer node(s)' }], gathered: [] });
  Verifier.prototype.retryClose = async function (...args) {
    if (this.round.hasResult(w.rid, eid, this.round.pubkey)) return retryClose.apply(this, args);
    db.prepare(`INSERT INTO results (${Object.keys(mine)}) VALUES (${Object.keys(mine).map(() => '?')})`).run(...Object.values(mine));   // as signed in time
    return { entryId: eid, stored: true, resultId: new Uint8Array(mine.result_id), outcome: 'FORFEIT', score: 0, playerPubkey: entry.playerPubkey, stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n };
  };
  const threwIn = failRead('putCloseHold', inWatch);
  await w.restartA();
  Verifier.prototype.settleRound = settleRound;
  assert.ok(await until(() => threwIn.length, 5000), 'the write failed');
  const goesOn = await until(() => passes > threwIn[0] + 2, 3000);
  await pushFinal(w, eid);
  return { goesOn, paid: await until(() => !!paidFinal(w, eid), 4000), said: errors.filter((e) => e.includes(LOCKED)).length };
};

/** A read that fails on every pass, and one that fails every close: passes, closes and lines over two seconds. */
CASES['a read that fails every time'] = async () => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1200);
  const count = async () => { const from = passes, closes = closesOf(w); await wait(2000); return { passes: passes - from, closes: closesOf(w) - closes }; };
  const quiet = await count();
  const threwIn = failRead('noQuorum', (f) => inWatch(f) && has(f, 'notFinalYet'), Infinity);
  const failing = await count();
  return { quiet, failing, threw: threwIn.length, said: errors.filter((e) => e.includes(LOCKED)).length };
};
/** The first close fails each time it runs, and the next start closes the round. */
CASES['a first close that fails every time'] = async () => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1200);
  const threwIn = failRead('entriesOf', top('settleTheStakes'), Infinity);
  await w.restartA();
  await wait(2500);
  const tries = threwIn.length, said = saidLocked();
  threwIn.heal();
  await w.restartA();
  await pushFinal(w, w.eids[0]);
  return { tries, said, paid: await until(() => !!paidFinal(w, w.eids[0]), 4000) };
};

/** The server is closed while a pass waits for one run's FINAL signatures, and its store with it; another run follows. */
CASES['a shutdown inside a pass'] = async () => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  await wait(1200);
  const asking = Promise.withResolvers(), answer = Promise.withResolvers();
  answers.set(`${w.peer}/final-sig`, () => { if (inPass.getStore() === undefined) return nothing(); asking.resolve(); return answer.promise; });
  await w.restartA();
  await asking.promise;
  await wait(300);   // the entry's re-run watch, started in that pass, asks first
  const from = passes, { db } = w.a.round;
  await w.a.close();
  db.close();
  let reads = 0;
  const { noQuorum } = Round.prototype;
  Round.prototype.noQuorum = function (...args) { if (new Error().stack.split('\n')[2].includes('at decidedHere ')) reads++; return noQuorum.apply(this, args); };
  answer.resolve(nothing());
  await wait(800);
  return { passesAfter: passes - from, reads, said: errors.filter((e) => /\[verify\]/.test(e)).length };
};

// ---- the first close of a paying round fails at every seat
/** Two seats, two players, a stake lock each, a replayed game or (`rps`) a head-to-head one: what the federation took and paid once each seat's first close had failed. */
const START = 300, TICKS = 600;
const rpsRound = () => lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], finality: { everyMs: 100, maxEveryMs: 200, closeTurnMs: 200 } }, minScore: 2, leadMs: Number(msForTicks(2 * START + TICKS).ms) + 6000,
  round: { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: TICKS, startDeadlineTicks: START } });
/** Every run agreed and published at each seat, however slow the machine: a result that comes after the clock has skipped past the window counts for nothing. */
const resultsHeld = async (w) => assert.ok(await until(() => w.nodes.every((d) => d.round.entriesOf(w.rid).every(({ entryId }) => {
  const f = resultFinality(d.round, w.rid, entryId);
  return f.state === 'PROVISIONALLY_FINAL' && f.published === true;
})), 45000), 'every seat holds every result inside the window');
async function paidAfter(fail, { rps = false, arm = null } = {}) {
  const threw = fail ? fail() : [];
  let replays = 0;
  const { settleRound } = Verifier.prototype;
  Verifier.prototype.settleRound = function (...args) { replays++; return settleRound.apply(this, args); };
  const w = await (rps ? rpsRound() : lockRound({ leadMs: 3000 }));
  holdClock();   // the round does not end before both have played, however slow the machine (kanban #7792)
  try {
    for (const d of w.nodes) d.settlements.retryUnsettled = async () => [];   // the close and its watch alone
    if (rps) {
      skipTo(Number(w.c.committeeTimeMs) + 20);
      const who = (name, k) => ({ name, key: b32(k), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
      const plays = [];
      for (const [name, k, move] of [['scissors', 0x71, 2], ['rock', 0x72, 0]]) {
        const salt = new Uint8Array(randomBytes(32));
        plays.push({ move, salt, ...await lockAndPlay(w, who(name, k), { hidden: { move, salt }, noMarks: true, address: true }) });
      }
      skipTo(Number(w.c.entryCloseMs) + 500);
      for (const p of plays) for (const d of w.nodes)
        await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(p.eid)}`, { method: 'POST', body: JSON.stringify({ move: p.move, salt: toHex(p.salt) }) });
    } else {
      await lockAndPlay(w, WINNER, { address: true });
      await lockAndPlay(w, LOSER);
    }
    if (arm) for (const d of w.nodes) arm(d, () => threw.push(d));
    releaseClock();
    await closeRound(w, { inside: () => resultsHeld(w) });
    const got = await untilSettled(w, 15000, { every: true });
    await wait(1500);
    const seats = w.c.nodes.map((k) => toHex(refundKeyOf(k)));
    const paid = w.port.settlements.flatMap((s) => s.payouts).filter((p) => !seats.includes(toHex(p.payoutPk)));
    const own = w.nodes.map((d) => d.round.entriesOf(w.rid).map(({ entryId }) =>
      d.round.results(w.rid, entryId).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey)).length));
    return { threw: threw.length, replays, state: got.state, settlements: w.port.settlements.length, winnersPaid: paid.length, ownResults: own };
  } finally { await w.close(); }
}
CASES['close: its first read'] = () => paidAfter(() => failRead('entriesOf', top('settleTheStakes')));
CASES['close: its last read'] = () => paidAfter(() => failRead('get', (() => {
  const seen = new Map();
  return (f, [rid]) => { if (!top('settleTheStakes')(f)) return false; const n = (seen.get(rid) ?? 0) + 1; seen.set(rid, n); return n === 2; };
})()), { rps: true });
CASES['close: the replays'] = () => paidAfter(() => failRead('get', (f) => /onRoundClosed/.test(f[0])), { rps: true });
CASES['close: the watch\'s own start'] = () => paidAfter(() => failRead('get', top('watchFinality')), { rps: true });
CASES['close: who is in the round'] = () => paidAfter(() => failRead('signerNodes', (f) => /membersKnown/.test(f[0])), { rps: true });
CASES['close: the look for its game'] = () => paidAfter(null, { arm: (d, threw) => {
  let armed = true;
  // not decideOutage's own look, which has its own catch
  onStore(d, (stack) => (armed && from('headToHeadRound')(stack) && !from('decideOutage')(stack) ? (armed = false, threw(), locked()) : null));
} });
/** Who is in the round is never learned: asked again until the result window ends, and no longer. */
CASES['who is in the round, never learned'] = async () => {
  const w = await rpsRound();
  const threwIn = failRead('signerNodes', (f) => /membersKnown/.test(f[0]), Infinity);
  try {
    for (const d of w.nodes) await tell(d.port, `close ${toHex(w.rid)}`);
    await wait(1500);
    const inside = threwIn.length;
    skipTo(Number(windowsOf(w.c).finalAfterMs) + 50);
    await wait(1500);
    const had = threwIn.length;
    await wait(2000);
    return { again: inside > w.nodes.length, after: threwIn.length - had };
  } finally { await w.close(); }
};

// ---- a paying round of two seats, a winner and a loser
/** `arm(seat)` once both have played, `inside` in the objection window; `window: false` closes the round and waits for nothing. */
async function paying(arm, { inside = null, window = true, finality = null } = {}) {
  const w = await lockRound({ leadMs: 3000, ...(finality ? { serveOpts: { finality } } : {}) });
  holdClock();   // as in paidAfter
  for (const d of w.nodes) d.settlements.retryUnsettled = async () => [];
  await lockAndPlay(w, WINNER, { address: true });
  await lockAndPlay(w, LOSER);
  for (const d of w.nodes) arm?.(d, w);
  releaseClock();
  await closeRound(w, { window, inside: async () => { await resultsHeld(w); await inside?.(w); } });
  return w;
}
const paidOnce = async (w) => {
  const got = await untilSettled(w, 45000);
  const winner = toHex(refundKeyOf(WINNER.key));
  return { state: got.state, settlements: w.port.settlements.length, winnersPaid: [...w.port.payouts.values()].filter((p) => toHex(p.payoutPk) === winner).length };
};
/** Each place a pass reads the store from fails once, one a pass: a place is the chain of server.js lines from `ticked` down to the read. */
CASES['every place of a pass, one after the other'] = async () => {
  const places = new Set(), failedIn = new Set();
  const w = await paying(null, { inside: async (x) => {
    for (const d of x.nodes) onStore(d, (stack) => {
      const chain = stack.split('\n').slice(2), last = chain.findIndex((l) => /at ticked \(/.test(l)), pass = inPass.getStore();
      if (last < 0 || pass === undefined || failedIn.has(pass)) return null;
      const place = chain.slice(0, last + 1).map((l) => (/at (?:async )?([\w.#<>]+)[^\n]*server\.js:(\d+)/.exec(l) || []).slice(1).join(':')).filter(Boolean).join(' < ');
      if (places.has(place)) return null;
      places.add(place);
      failedIn.add(pass);
      return locked();
    });
    for (let had = -1; had < places.size; await wait(700)) had = places.size;
  } });
  const paid = await paidOnce(w);
  await w.close();
  console.log(`PLACES ${places.size}\n${[...places].join('\n')}`);
  return { ...paid, reached: ['watchNoQuorum', 'decidedHere', 'moved'].map((fn) => [...places].some((p) => p.includes(`${fn}:`))) };
};
/** A pass fails at its first read, past the window: it backs off as any pass there. */
CASES['a read that fails every time, past the window'] = async () => {
  const w = await seven({ leadMs: 4000, finality: { everyMs: 100, maxEveryMs: 800, windowMs: 500, rerunMs: 60000 } });
  let tries = 0;
  onStore(w.holder, (stack) => (from('watchNoQuorum')(stack) && from('ticked')(stack) ? (tries++, locked()) : null));
  signRun(w, 'agrees', () => ({}));
  assert.ok(await until(() => tries > 0, 10000), 'the watch stands');
  await wait(3000);
  const got = { tries };
  await w.close();
  return got;
};

// ---- a close that fails for good: before its watch stands (the replays), or in it (the settling)
const PLACES = { 'before its watch': /at (async )?Verifier\.onRoundClosed /, 'in its watch': /at (async )?settleTheStakes / };
/** Counts the closes that fail at `place` into `tries`, until `healed()`. */
const failCloses = (place, tries, healed = () => false) => (d) => onStore(d, (stack) => {
  if (healed() || !PLACES[place].test(stack.split('\n')[2])) return null;
  tries.push(d);
  return locked();
});
for (const place of Object.keys(PLACES)) {
  CASES[`a close that fails for good, ${place}`] = async () => {
    const tries = [];
    const w = await paying(failCloses(place, tries), { window: false, finality: { everyMs: 100, maxEveryMs: 200, closeTurnMs: 400, closeGiveUpMs: 2000 } });
    await wait(4500);
    const had = tries.length, said = saidLocked(), left = errors.filter((l) => l.endsWith('left to the next start')).length;
    await wait(1500);
    await w.close();
    return { tries: had, after: tries.length - had, said, left };
  };
}
CASES['a close that fails for three seconds'] = async () => {
  const tries = [];
  let healed = false, got = null;
  const fail = failCloses('before its watch', tries, () => healed);
  const w = await paying((d) => {
    fail(d);
    setTimeout(() => { if (!healed) { healed = true; got = { tries: tries.length, said: saidLocked() }; } }, 3000);
  }, { finality: { everyMs: 100, closeTurnMs: 200 } });
  const paid = await paidOnce(w);
  await w.close();
  return { ...paid, ...got };
};
/** The start's walk may close a round again whose failed close still waits: one close, not two. */
CASES['another close comes before the one that waits'] = async () => {
  const tries = [];
  let healed = false, replays = 0;
  const w = await paying((d) => {
    const { settleRound } = d.verifier;
    d.verifier.settleRound = function (...args) { replays++; return settleRound.apply(this, args); };
    failCloses('before its watch', tries, () => healed)(d);
  }, { window: false, finality: { everyMs: 6000 } });
  await until(() => tries.length === 2, 1500);   // each seat's next close waits 6 s, longer than a close takes
  healed = true;
  for (const d of w.nodes) {
    d.round.db.prepare('UPDATE rounds SET state = 0 WHERE round_id = ?').run(w.rid);
    await tell(d.port, `close ${toHex(w.rid)}`);
  }
  await wait(8000);
  await w.close();
  return { failed: tries.length, replays };
};
/** 43 more rounds at this seat, copies of `w`'s, whose replays throw every time. Returns how often one did. */
const BROKEN = 'the replays of this round do not end';
async function brokenRounds(d, w) {
  const { db } = d.round, tries = [];
  const row = db.prepare('SELECT * FROM rounds WHERE round_id = ?').get(w.rid);
  const ids = new Set(Array.from({ length: 43 }, () => randomBytes(32).toString('hex')));
  const { settleRound } = d.verifier;
  d.verifier.settleRound = function (rid, ...args) { if (!ids.has(toHex(rid))) return settleRound.call(this, rid, ...args); tries.push(rid); return Promise.reject(new Error(BROKEN)); };
  for (const id of ids) {
    db.prepare(`INSERT INTO rounds (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`).run(...Object.values({ ...row, round_id: Buffer.from(id, 'hex'), state: 0 }));
    await tell(d.port, `close ${id}`);
  }
  return tries;
}
/** A paying round whose closes fail in its watch for some seconds, longer than the wait after which a watch that never closed is left, at seats where 43 others never close. */
const honest = (finality, atLeast, failsMs) => async () => {
  const tries = [], broken = [];
  let healed = false;
  const w = await paying(null, { finality: { everyMs: 100, closeTurnMs: 1000, closeGiveUpMs: 2000, ...finality }, inside: async (x) => {
    for (const d of x.nodes) { broken.push(await brokenRounds(d, x)); failCloses('in its watch', tries, () => healed)(d); }
    await wait(1000);   // each of them has failed twice
  } });
  await until(() => tries.length >= atLeast, 30000);
  await wait(failsMs);
  healed = true;
  const from = Date.now(), before = w.port.settlements.length;
  const paid = await until(() => w.port.settlements.length === 1, 20000);
  const ms = Date.now() - from, got = broken.map((b) => b.length);
  await w.close();
  return { before, paid, ms, broken: got };
};
CASES['an honest round beside 43 that never close'] = honest({ maxEveryMs: 200 }, 4, 3000);
CASES['an honest round whose passes are far apart'] = honest({ everyMs: 6000 }, 6, 300);   // a turn, 1 s, does not wait for the next pass
/** A round whose watch stands and fails is closed a second time, which fails before its watch: each waits on its own, and the watch's close returning ends neither the other's wait nor the seat. */
CASES['a second close beside the watch that stands'] = async () => {
  const inside = [], before = [];
  let watchHealed = false, healed = false;
  const again = new Set();
  const w = await paying((d) => {
    onStore(d, (stack) => {
      const at = stack.split('\n')[2];
      if (!watchHealed && PLACES['in its watch'].test(at)) { inside.push(d); return locked(); }
      if (!healed && again.has(d) && PLACES['before its watch'].test(at)) { before.push(d); return locked(); }
      return null;
    });
  }, { window: false, finality: { everyMs: 100, maxEveryMs: 100, closeTurnMs: 1000 } });
  assert.ok(await until(() => new Set(inside).size === 2, 5000), 'each watch stands');
  for (const d of w.nodes) {
    again.add(d);
    d.round.db.prepare('UPDATE rounds SET state = 0 WHERE round_id = ?').run(w.rid);
    await tell(d.port, `close ${toHex(w.rid)}`);
  }
  assert.ok(await until(() => new Set(before).size === 2, 5000), 'each second close threw');
  for (const d of w.nodes) await brokenRounds(d, w);
  await wait(1500);
  await resultsHeld(w);   // each seat posts and fetches only inside a close: both hold both before the hour passes
  const { now } = Date;
  Date.now = () => now() + 3601000;   // an hour later
  watchHealed = true;
  await wait(1500);
  const had = before.length;
  await wait(2500);
  const goesOn = before.length > had;
  healed = true;
  skipTo(Number(windowsOf(w.c).finalAfterMs) + 50);
  const got = await paidOnce(w);
  await wait(1500);
  const last = before.length;
  await wait(1500);
  await w.close();
  return { ...got, goesOn, after: before.length - last };
};
CASES['a shutdown while a close waits to run again'] = async () => {
  const tries = [];
  const w = await paying(failCloses('before its watch', tries), { window: false, finality: { everyMs: 100, closeTurnMs: 300 } });
  await wait(500);
  await w.close();
  const had = tries.length;
  await wait(2000);
  return { again: had > w.nodes.length, after: tries.length - had };
};

const result = await CASES[process.argv[2]]();
for (const fn of after) await fn();
console.log(`RESULT ${JSON.stringify(result)}`);
process.exit(0);
