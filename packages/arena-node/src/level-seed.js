// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DAY ROUND'S LEVEL SEED AT A SEAT (RULED #5363, comment 15947, follow-up to #5219; kanban #5144). A core derives the seed of a day round
// from the attested candles and the round id (Orange Pill Run: ruling 12050 Q2). What decides whether a seed exists is the core's allocation
// bound of #5219 - the same at every seat - never a wall clock, which differs from seat to seat and with load. So:
//  - the seed is derived OFF the request thread (the sandbox's callAsync), once per round, as soon as the seat holds the day's level, and
//    kept on disk (day-level.js keepSeed); every later ask - and a restart - reads the kept seed;
//  - an ask while it is being derived answers "not ready", never a refusal: the seat serves no level of that day until it has the seed;
//  - a LOCAL guard ends a hung core (core-sandbox.js LEVEL_SEED_GUARD_MS a call, LEVEL_SEED_TRY_GUARD_MS a try). Hitting it, or a heap death,
//    is no answer: the seat derives again after LEVEL_SEED_RETRY_MS, records nothing and signs nothing from it (#4445 (1));
//  - a refusal by the bound (alike at every seat) is not kept either; it is asked again after LEVEL_SEED_REFUSED_MS (kanban #4797).
// Seats therefore never disagree on a seed: each has the same one, or none yet.
import { createHash } from 'node:crypto';
import { LEVEL_SEED_TRIES } from './core-depth.js';

export const LEVEL_SEED_RETRY_MS = 5000;
export const LEVEL_SEED_REFUSED_MS = 60000;
export const NOT_READY_SAID = 'not ready: this seat is still deriving the day\'s level seed';
// no answer (the core did not answer at all - the seat's own guard, its heap, its process): not the core's verdict, so derived again soon
const NO_ANSWER = /did not stop within \d+ ms|thread died|out of its heap|grew this node by|core process|could not be reached|its thread was ended/;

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
  }

  /** The seed of a round for these candles: { ready: true, seed, k } at once from what is kept, else { ready: false, why } and derived off the thread. */
  ask({ roundHex, core, config, candles, candlesHash }) {
    const slot = seedSlot(core, config), key = `${roundHex}|${slot}`;
    const fits = (v) => v && Number.isSafeInteger(v.seed) && v.candlesHash === candlesHash;
    let v = this.kept.get(key);
    if (!fits(v)) {
      let disk = null; try { disk = this.store.seedKept(roundHex, slot); } catch { disk = null; }
      if (fits(disk)) { v = disk; this.kept.set(key, v); }
    }
    if (fits(v)) return { ready: true, seed: v.seed, k: v.k };
    const w = this.work.get(key);
    if (w && w.running) return { ready: false, why: NOT_READY_SAID };
    if (w && w.until > this.now()) return { ready: false, why: w.why };
    this.work.set(key, { running: this.#derive(key, roundHex, slot, core, config, candles, candlesHash) });
    return { ready: false, why: NOT_READY_SAID };
  }

  /** The derivation running for a round, if any (tests and the duty wait on it). */
  pending(roundHex, core, config) { const w = this.work.get(`${roundHex}|${seedSlot(core, config)}`); return w && w.running ? w.running : null; }

  async #derive(key, roundHex, slot, core, config, candles, candlesHash) {
    const short = roundHex.slice(0, 16);
    let got;
    try {
      await null;   // never on the asker's stack
      got = await deriveLevelSeed(this.sandboxOf(core), { candles, roundId: roundHex, config });
    } catch (e) {
      const why = String(e && e.message);
      const none = NO_ANSWER.test(why);
      this.work.set(key, { until: this.now() + (none ? LEVEL_SEED_RETRY_MS : LEVEL_SEED_REFUSED_MS),
        why: none ? `${NOT_READY_SAID} (no answer from its core yet: derived again)` : 'the day\'s core gave no level seed (refused): asked again in a minute' });
      this.log(`[day-round] ${short}: ${none ? 'no answer' : 'no level seed'} from its core: ${why}`);
      return null;
    }
    if (!got || typeof got !== 'object' || !Number.isSafeInteger(got.seed)) {
      this.work.set(key, { until: this.now() + LEVEL_SEED_REFUSED_MS, why: 'the day\'s core gave no level seed: asked again in a minute' });
      this.log(`[day-round] ${short}: its core answered no safe-integer level seed`);
      return null;
    }
    const v = { seed: got.seed, k: Number.isSafeInteger(got.k) ? got.k : null, candlesHash };
    try { this.store.keepSeed(roundHex, slot, v); } catch (e) { this.log(`[day-round] ${short}: the level seed was not kept on disk: ${e.message}`); }
    this.kept.set(key, v);
    this.work.delete(key);
    return v;
  }
}
