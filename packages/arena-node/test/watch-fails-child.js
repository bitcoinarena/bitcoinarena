// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CASE OF watch-fails.test.js IN A PROCESS OF ITS OWN (kanban #6116, #6124): `node watch-fails-child.js <case>`. No test runner is here, whose
// handler would hold a rejected promise: what the seat leaves unhandled ends this process, as it ends a seat's. The last line is `RESULT {json}`.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { b32, wait, say as tell, WINNER, LOSER } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { once, money, asked, inPass, passes, answers, nothing, until, forfeitReopened, pushFinal, paidFinal, closesOf } from './close-leaves-pass-fixture.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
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
  return threwIn;
}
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
CASES['a first close that fails every time'] = async () => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1200);
  const threwIn = failRead('entriesOf', top('settleTheStakes'), Infinity);
  await w.restartA();
  await wait(1200);
  const from = passes, had = threwIn.length;
  await wait(2000);
  return { passes: passes - from, tries: threwIn.length - had, said: errors.filter((e) => e.includes(LOCKED)).length };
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
const rpsRound = () => lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS], finality: { everyMs: 100, maxEveryMs: 200 } }, minScore: 2, endMs: testNow() + Number(msForTicks(2 * START + TICKS).ms) + 6000,
  round: { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: TICKS, startDeadlineTicks: START } });
async function paidAfter(fail, { rps = false } = {}) {
  const threw = fail();
  let replays = 0;
  const { settleRound } = Verifier.prototype;
  Verifier.prototype.settleRound = function (...args) { replays++; return settleRound.apply(this, args); };
  const w = await (rps ? rpsRound() : lockRound());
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
    await closeRound(w);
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

const result = await CASES[process.argv[2]]();
for (const fn of after) await fn();
console.log(`RESULT ${JSON.stringify(result)}`);
process.exit(0);
