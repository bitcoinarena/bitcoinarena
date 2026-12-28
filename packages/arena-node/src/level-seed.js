// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY ROUND'S LEVEL SEED AT A SEAT (RULED #5363, comment 15947, follow-up to #5219; kanban #5144). A core derives the seed of a day round
// from the attested candles and the round id (Orange Pill Run: ruling 12050 Q2). What decides whether a seed exists is the core's allocation
// bound of #5219 - the same at every seat - never a wall clock, which differs from seat to seat and with load. So:
//  - the seed is derived OFF the request thread (the sandbox's callAsync), once per round, as soon as the seat holds the day's level, and
//    kept on disk (day-level.js keepSeed); every later ask - and a restart - reads the kept seed;
//  - an ask while it is being derived answers "not ready", never a refusal: the seat serves no level of that day until it has the seed;
//  - a LOCAL guard ends a hung core (core-sandbox.js LEVEL_SEED_GUARD_MS a call, LEVEL_SEED_TRY_GUARD_MS a try). Hitting it, or a heap death,
//    is no answer: the seat derives again after LEVEL_SEED_RETRY_MS, records nothing and signs nothing from it (#4445 (1)); each further try
//    of that round without an answer doubles the wait, up to LEVEL_SEED_RETRY_MAX_MS;
//  - at most LEVEL_SEED_AT_ONCE derivations run; up to LEVEL_SEED_QUEUE_MAX rounds wait, the open one that closes soonest first, a closed
//    round behind every open one. Asking never starts more than that, whoever asks;
//  - a refusal by the core's own count (the bound, alike at every seat and every try) is kept in memory for that round, core and candles and
//    not derived again (kanban #5381); every other refusal is asked again after LEVEL_SEED_REFUSED_MS (kanban #4797).
// Seats therefore never disagree on a seed: each has the same one, or none yet.
import { createHash } from 'node:crypto';
import { LEVEL_SEED_TRIES } from './core-depth.js';

// TWO AT ONCE: each derivation is a core thread of its own, seconds of CPU and much heap, and several seats share a host. Two, not one, so that
// a slow or hung try (up to the guard) does not stop every other round
export const LEVEL_SEED_AT_ONCE = 2;
export const LEVEL_SEED_QUEUE_MAX = 32;
export const LEVEL_SEED_RETRY_MS = 5000;
export const LEVEL_SEED_RETRY_MAX_MS = 600000;
export const LEVEL_SEED_REFUSED_MS = 60000;
// A CLOSED ROUND WITH A RUN THIS SEAT HAS NOT SIGNED YET (`owed`, kanban #5219) goes before the open ones and never waits longer than this: at the
// round's end + 1205 s an entry short of its threshold is VOID (finality.js), and a wait of up to LEVEL_SEED_RETRY_MAX_MS reached past that
export const LEVEL_SEED_OWED_MAX_MS = 60000;
export const NOT_READY_SAID = 'not ready: this seat is still deriving the day\'s level seed';
// no answer (the core did not answer at all - the seat's own guard, its heap, its process): not the core's verdict, so derived again soon
const NO_ANSWER = /did not stop within \d+ ms|thread died|out of its heap|grew this node by|core process|could not be reached|its thread was ended/;

const FIXED_REFUSAL = /the core allocated more than \d+ objects, arrays, functions and strings|the core grew its strings by more than \d+ bytes|the core keeps more than \d+ bytes of state/;
export const REFUSED_SAID = 'the day\'s core gave no level seed (refused by its own count)';
const REFUSED_KEPT_MAX = 64;
const FAILS_KEPT_MAX = 64;

/** The seed of one round from its core: try by try for a version-40 core with levelSeedTry (each its own call, its own guard), else one levelSeed call. */
export async function deriveLevelSeed(box, { candles, roundId, config }) {
  const meta = box.meta || {};
  if (meta.levelSeedTry) {
    let first = null;
    for (let i = 0; i < LEVEL_SEED_TRIES; i++) {
      const got = await box.callAsync('levelSeedTry', { candles, roundId, config, i });
      const some = got !== null && typeof got === 'object';
      if (i === 0) first = some ? got : null;
      if (some && got.none !== true) return got;
    }
    return first;
  }
  return box.callAsync('levelSeed', { candles, roundId, config });
}

/** How urgent a round's seed is to this seat: { closed, owed, closesAt }. Orders the wait for a place and bounds it; never changes a seed. */
export function seedUrgency(round, rid, { endMs = null, now = round.now(), closed = false } = {}) {
  const closesAt = endMs === null ? Infinity : Number(endMs);
  if (!closed && now < closesAt) return { closed: false, owed: false, closesAt };
  let owed = false;
  try {
    owed = round.signerNodes(rid).some((k) => Buffer.compare(Buffer.from(k), Buffer.from(round.pubkey)) === 0)
      && round.entriesOf(rid).some((e) => !round.hasResult(rid, e.entryId, round.pubkey) && !round.noQuorum(e.entryId) && !round.entryVoid(e.entryId));
  } catch { owed = false; }
  return { closed: true, owed, closesAt };
}

/** Where a seed is kept: per core (its source hash) and config - the seed's inputs besides the round and its candles. */
export function seedSlot(core, config) {
  const id = `${core.sourceHash || core.hash || core.url}\0${core.v40 === true ? 'v40' : ''}\0${JSON.stringify(config || {})}`;
  return `seed:${createHash('sha256').update(id).digest('hex')}`;
}

export class LevelSeeds {
  /** store: { seedKept(roundHex, slot), keepSeed(roundHex, slot, v) } (day-level.js); sandboxOf(core): the core's sandbox. */
  constructor({ store, sandboxOf, now = () => Date.now(), log = (line) => console.log(line) }) {
    Object.assign(this, { store, sandboxOf, now, log });
    this.kept = new Map();   // key -> { seed, k, candlesHash }
    this.work = new Map();   // key -> { running: Promise } | { until: ms, why }
    this.queue = new Map();   // key -> the job waiting for one of the LEVEL_SEED_AT_ONCE places
    this.running = 0;
    this.fails = new Map();   // key -> tries in a row without an answer
    this.refused = new Set();   // key|candles hash: refused by the core's own count, the same at every try
  }

  /** The seed of a round for these candles: { ready: true, seed, k } at once from what is kept, else { ready: false, why } and derived off the thread.
   *  closed, owed, closesAt (ms) only order and bound the wait (seedUrgency); they never change a seed. */
  ask({ roundHex, core, config, candles, candlesHash, closed = false, owed = false, closesAt = Infinity }) {
    const slot = seedSlot(core, config), key = `${roundHex}|${slot}`;
    const fits = (v) => v && Number.isSafeInteger(v.seed) && v.candlesHash === candlesHash;
    let v = this.kept.get(key);
    if (!fits(v)) {
      let disk = null; try { disk = this.store.seedKept(roundHex, slot); } catch { disk = null; }
      if (fits(disk)) { v = disk; this.kept.set(key, v); }
    }
    if (fits(v)) return { ready: true, seed: v.seed, k: v.k };
    if (this.refused.has(`${key}|${candlesHash}`)) return { ready: false, why: REFUSED_SAID };
    const w = this.work.get(key);
    if (w && w.running) return { ready: false, why: NOT_READY_SAID };
    if (w && (owed ? Math.min(w.until, w.since + LEVEL_SEED_OWED_MAX_MS) : w.until) > this.now()) return { ready: false, why: w.why };
    this.#enqueue({ key, roundHex, slot, core, config, candles, candlesHash, closed, owed, closesAt });
    return { ready: false, why: NOT_READY_SAID };
  }

  // asked twice = one job, with what was said last. A full queue drops its least urgent job for a more urgent one, else takes no new one:
  // either is asked again by the next ask, nothing is recorded
  #enqueue(job) {
    const queued = this.queue.get(job.key);
    if (queued) { Object.assign(queued, job); return; }
    if (this.queue.size >= LEVEL_SEED_QUEUE_MAX) {
      let last = null;
      for (const j of this.queue.values()) if (!last || !this.#before(j, last)) last = j;
      if (!this.#before(job, last)) return;
      this.queue.delete(last.key);
      last.end(null);
    }
    job.done = new Promise((end) => { job.end = end; });
    this.queue.set(job.key, job);
    queueMicrotask(() => this.#start());   // after the asker's whole turn: a beat's asks are ordered before the first of them starts
  }

  // a closed round that still owes a signature, then the open ones, then the other closed ones; in each the soonest close; equal: the one asked first
  #before(a, b) {
    const now = this.now(), turn = (j) => (j.owed ? 0 : j.closed || j.closesAt <= now ? 2 : 1);
    return turn(a) !== turn(b) ? turn(a) < turn(b) : a.closesAt < b.closesAt;
  }

  #start() {
    while (this.running < LEVEL_SEED_AT_ONCE && this.queue.size) {
      let next = null;
      for (const j of this.queue.values()) if (!next || this.#before(j, next)) next = j;
      const job = next, done = (v) => { this.running--; job.end(v); this.#start(); };
      this.queue.delete(job.key);
      this.running++;
      this.work.set(job.key, { running: job.done });
      this.#derive(job).then(done, () => { this.work.delete(job.key); done(null); });
    }
  }

  /** The derivation running or waiting for a round, if any (tests wait on it). */
  pending(roundHex, core, config) {
    const key = `${roundHex}|${seedSlot(core, config)}`, w = this.work.get(key);
    if (w && w.running) return w.running;
    return this.queue.get(key)?.done || null;
  }

  async #derive({ key, roundHex, slot, core, config, candles, candlesHash }) {
    const short = roundHex.slice(0, 16);
    let got;
    try {
      got = await deriveLevelSeed(this.sandboxOf(core), { candles, roundId: roundHex, config });
    } catch (e) {
      const why = String(e && e.message);
      if (FIXED_REFUSAL.test(why)) {
        this.refused.add(`${key}|${candlesHash}`);
        if (this.refused.size > REFUSED_KEPT_MAX) this.refused.delete(this.refused.values().next().value);
        this.work.delete(key);
        this.fails.delete(key);
        this.log(`[day-round] ${short}: no level seed from its core: ${why}`);
        this.log(`[day-round] ${short}: that refusal is the core's own count, the same at every try: not asked again for this round`);
        return null;
      }
      const none = NO_ANSWER.test(why);
      this.work.set(key, { since: this.now(), until: this.now() + (none ? this.#waitAfterNoAnswer(key) : LEVEL_SEED_REFUSED_MS),
        why: none ? `${NOT_READY_SAID} (no answer from its core yet: derived again)` : 'the day\'s core gave no level seed (refused): asked again in a minute' });
      if (!none) this.fails.delete(key);
      this.log(`[day-round] ${short}: ${none ? 'no answer' : 'no level seed'} from its core: ${why}`);
      return null;
    }
    if (!got || typeof got !== 'object' || !Number.isSafeInteger(got.seed)) {
      this.work.set(key, { since: this.now(), until: this.now() + LEVEL_SEED_REFUSED_MS, why: 'the day\'s core gave no level seed: asked again in a minute' });
      this.fails.delete(key);
      this.log(`[day-round] ${short}: its core answered no safe-integer level seed`);
      return null;
    }
    const v = { seed: got.seed, k: Number.isSafeInteger(got.k) ? got.k : null, candlesHash };
    try { this.store.keepSeed(roundHex, slot, v); } catch (e) { this.log(`[day-round] ${short}: the level seed was not kept on disk: ${e.message}`); }
    this.kept.set(key, v);
    this.work.delete(key);
    this.fails.delete(key);
    return v;
  }

  #waitAfterNoAnswer(key) {
    const n = (this.fails.get(key) || 0) + 1;
    this.fails.delete(key);
    this.fails.set(key, n);
    if (this.fails.size > FAILS_KEPT_MAX) this.fails.delete(this.fails.keys().next().value);
    return Math.min(LEVEL_SEED_RETRY_MS * 2 ** (n - 1), LEVEL_SEED_RETRY_MAX_MS);
  }
}
