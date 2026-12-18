// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE REPLAY QUEUE, AND AN OBJECTION NEVER WAITS BEHIND A RUN NOBODY DISPUTED.
//
// PRIORITIES names the pool: worker threads, each importing the core once;
// "Priority: objected runs first, then top-ranked, then the rest. Capacity is
// MEASURED, not assumed." (Quoted without the package's own name, because the
// guard test that keeps this daemon to one door reads these files as TEXT -
// and a comment that mentions the core is exactly as suspicious as an import
// until somebody looks.)
//
// ORDER IS NOT ARRIVAL. A node has one machine and a round has many players,
// so everything cannot be replayed at once and something decides what goes
// first. First-come-first-served sounds fair and is the one rule an attacker
// can use: section 13A gives an objection a WINDOW, so flooding a node with
// undisputed runs at the moment somebody objects would push the objection past
// the end of it, and a veto that expires unheard is a veto that was never
// there. So an objection leaves the queue while an unobjected run sits, and
// that is the whole point rather than a tuning preference.
//
// WHAT THIS COSTS, SAID OUT LOUD: a stream of objections does starve the rest.
// That is the accepted trade - an objection has a deadline and an ordinary
// replay does not - and it is why the classes are three and not a score.
//
// IT IS NOT A SECOND DOOR. Nothing here touches the simulator; it decides only
// WHEN `replay.js` is asked, and `replay.js` is still the only file in this
// daemon that reaches the core.
import { coreAnswersRefused } from './runtime-pin.js';   // kanban #4221
import { medianSpeed } from '../../arena-protocol/src/replay-budget.js';
import { MS_PER_TICK_NUM, MS_PER_TICK_DEN } from '../../arena-protocol/src/tick.js';
import { replayInWorker } from './replay.js';

/** Objected first, then the board's leaders, then everybody else. */
export const OBJECTED = 0;
export const RANKED = 1;
export const REST = 2;

/**
 * WHICH QUEUE A JOB JOINS, and none of it is computed here.
 *
 * `objected` is a fact the node already holds - an objection was filed against
 * that run. `rank` is the board's, from letter 20, which builds the same order
 * on every node from signed finals; this file does not sort players and must
 * not, because a pool that decided who was winning would be a second
 * leaderboard. A job with neither is simply the rest.
 */
export const classOf = (job) => {
  if (job.objected) return OBJECTED;
  if (Number.isInteger(job.rank)) return RANKED;
  return REST;
};

/**
 * ONE GAME'S SLOW CORE DOES NOT HOLD ANOTHER GAME'S CLOSE (kanban #3578). A seat replays every hosted game through this one pool,
 * and a store core whose replay spins holds its worker until core-sandbox.js CALL_MS (120 s) ends it. So:
 * - a job's LANE is its core (by hash); inside each class the lanes take turns, and a lane never runs more than `workers` at once;
 * - a replay that has run past TURN_MS opens a SPARE slot (at most SPARE_MAX), but only for a lane with nothing running: the
 *   other games' closes start beside it instead of behind it, and a seat with one busy game still replays one at a time;
 * - a core whose replay did not stop is STRUCK on this pool: from then on it runs one job at a time, never in a spare slot, and
 *   its jobs go after every other lane's of the same class.
 * kanban #5838 (spec ruling, a LOCAL resource choice, never a protocol rule): a struck core's later jobs ran under the full CALL_MS
 * again, each up to 120 s of one CPU. Now each runs under STRUCK_CALL_MS (core-sandbox.js, 30 s: an honest long replay was measured
 * 8-9 s under load), one at a time. A job that hits either limit is NO ANSWER - its answer stays "not ok" as the worker gave it, so
 * nothing is signed for it (verdict.js resultFrom) and it may be asked again; never a refusal, never a VOID. The strike is this
 * seat's own: it lapses STRIKE_LAPSE_MS after its last renewal, or after STRIKE_CLEAN_JOBS jobs of the core in a row that finished;
 * a job that hits the short limit renews it. Seats need not agree: it changes only whether this seat answers, never what.
 */
export const TURN_MS = 5000;
export const SPARE_MAX = 2;
const laneOf = (job) => (job.core && typeof job.core.hash === 'string' ? job.core.hash : '');
const DID_NOT_STOP = /did not stop within \d+ ms/;
/** kanban #5838: a strike lapses an hour after its last renewal ... */
export const STRIKE_LAPSE_MS = 60 * 60 * 1000;
/** ... or after this many jobs of the core in a row that finished (did not hit a limit). */
export const STRIKE_CLEAN_JOBS = 5;

export class ReplayPool {
  /**
   * `workers` is how many replays may run at once, and it defaults to ONE
   * because capacity is a measurement of a machine and not a number to guess.
   * A node that has measured its own says so; a node that has not gets the
   * number that cannot be wrong. (The spare slots above open only while a replay is past its turn, kanban #3578.)
   */
  constructor({ workers = 1, turnMs = TURN_MS, spareMax = SPARE_MAX, now = Date.now } = {}) {
    if (!Number.isInteger(workers) || workers < 1)
      throw new RangeError('a pool runs at least one replay at a time');
    this.workers = workers;
    this.turnMs = turnMs;
    this.spareMax = spareMax;
    /** Per class, the lanes waiting (core hash -> FIFO of jobs), in turn order. */
    this.queues = [new Map(), new Map(), new Map()];
    /** What is running now: { lane, t0 }. */
    this.live = new Set();
    /** The cores whose replay did not stop on this pool: core hash -> { at: last strike (now()), clean: jobs finished since }. */
    this.struck = new Map();
    /** kanban #5838: the clock a strike lapses by (a test hands in its own). */
    this.now = now;
    /** The keys in the order they were STARTED - what a starvation claim is checked against. */
    this.order = [];
    /** THE MEASURED REPLAY SPEED (§34): the newest replays' wall time against the game time they covered. */
    this.samples = [];
  }

  get running() { return this.live.size; }

  /** The median speed of this machine's own replays (game ms per wall ms), or null before any (replay-budget.js). */
  measuredSpeed() { return medianSpeed(this.samples); }

  get waiting() { let n = 0; for (const q of this.queues) for (const jobs of q.values()) n += jobs.length; return n; }

  /**
   * Hand a finished run to the pool.
   *
   * THERE IS NO ARGUMENT FOR WHAT DOES THE REPLAYING. It was going to take one
   * so a test could watch the order without starting threads, and that is a
   * hole: a caller who can hand in the replayer can hand in a replayer that
   * agrees with anything. The order is watched through `order` instead, on
   * real workers. Resolves with `replay`'s own answer,
   * unchanged - the pool never edits a verdict, it only decides when it is
   * asked for.
   */
  submit(job) {
    if (!job || !job.key) throw new Error('a replay job needs a key to be named by');
    // kanban #4221: off the release's runtime no replay is signed - the answer is "not ok", as any replay that does not run
    { const why = coreAnswersRefused(); if (why) return Promise.resolve({ ok: false, why }); }
    return new Promise((resolve, reject) => {
      const q = this.queues[classOf(job)];
      const lane = laneOf(job);
      if (!q.has(lane)) q.set(lane, []);
      q.get(lane).push({ job, resolve, reject });
      this.#pump();
    });
  }

  /** kanban #5838: is `lane` struck now? A strike older than STRIKE_LAPSE_MS lapses here. */
  isStruck(lane) {
    const s = this.struck.get(lane);
    if (!s) return false;
    if (this.now() - s.at >= STRIKE_LAPSE_MS) { this.struck.delete(lane); return false; }
    return true;
  }

  /** kanban #5838: a job of `lane` ended - struck at a limit (the strike is set or renewed), or finished (counts toward the lapse). */
  #ended(lane, hitLimit) {
    if (hitLimit) { this.struck.set(lane, { at: this.now(), clean: 0 }); return; }
    if (!this.isStruck(lane)) return;
    const s = this.struck.get(lane);
    if (++s.clean >= STRIKE_CLEAN_JOBS) this.struck.delete(lane);
  }

  /** How many of `lane`'s replays run now. */
  #runningIn(lane) { let n = 0; for (const r of this.live) if (r.lane === lane) n++; return n; }

  /**
   * THE ONE PLACE THE ORDER IS DECIDED: the highest-priority class with a lane that may start, the lanes of a class in turn
   * (unstruck before struck), and FIFO inside a lane. `spare` is a start in a spare slot: only a lane with nothing running.
   */
  #take(spare) {
    const struckLive = [...this.live].some((r) => r.struck || this.isStruck(r.lane));
    for (const q of this.queues) {
      for (const pass of [false, true]) {
        for (const [lane, jobs] of q) {
          const struck = this.isStruck(lane);
          if (struck !== pass) continue;
          const n = this.#runningIn(lane);
          if (n >= this.workers || (spare && n > 0)) continue;
          if (struck && (spare || struckLive)) continue;
          const next = jobs.shift();
          // THE TURN: the lane goes to the back of its class (or leaves it, empty)
          q.delete(lane);
          if (jobs.length) q.set(lane, jobs);
          return { ...next, lane };
        }
      }
    }
    return null;
  }

  #pump() {
    for (;;) {
      let spare = false;
      if (this.live.size >= this.workers) {
        const now = Date.now();
        let overdue = 0;
        for (const r of this.live) if (now - r.t0 >= this.turnMs) overdue++;
        if (this.live.size >= this.workers + Math.min(this.spareMax, overdue)) return;
        spare = true;
      }
      const next = this.#take(spare);
      if (!next) return;
      // kanban #5838: a struck core's job runs under the short limit (replay.js `struck`), and is known as struck while it runs
      const struckRun = this.isStruck(next.lane);
      const run = { lane: next.lane, t0: Date.now(), struck: struckRun };
      this.live.add(run);
      this.order.push(next.job.key);
      // PAST ITS TURN, the pool looks again: what waits behind this replay may start beside it
      const turn = setTimeout(() => this.#pump(), this.turnMs);
      turn.unref?.();
      // THE CORE THE ROUND NAMES travels with the job (M3 R1): the worker replays under it, or refuses.
      const { transcript, entry, source, options, core } = next.job;
      const t0 = run.t0;
      const strike = (why) => this.#ended(next.lane, typeof why === 'string' && DID_NOT_STOP.test(why));
      Promise.resolve()
        .then(() => replayInWorker(transcript, entry, { ...options, core, source, ...(struckRun ? { struck: true } : {}) }))
        .then((answer) => {
          // a replay that ran: its speed is kept, the newest 50 (a refusal or a throw measures nothing). The ticks are the replay's
          // own count (replay.js answers them): a stored run crosses to the worker by its name, not its ticks
          const wallMs = Date.now() - t0;
          const ticks = answer && Number.isInteger(answer.ticks) ? answer.ticks : 0;
          if (ticks > 0 && wallMs > 0) { this.samples.push({ wallMs, gameMs: (ticks * Number(MS_PER_TICK_NUM)) / Number(MS_PER_TICK_DEN) }); if (this.samples.length > 50) this.samples.shift(); }
          strike(answer && answer.ok === false ? answer.why : null);
          return answer;
        }, (e) => { strike(e && e.message); throw e; })
        .then(next.resolve, next.reject)
        .finally(() => { clearTimeout(turn); this.live.delete(run); this.#pump(); });
    }
  }
}
