// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE LONG READING OF A SLASH AT A TIME (kanban #7530): this seat's own pass and up to 16 asks for its signature read
// beside each other. So each starts as a small reading. One that passes the bound below lets go of what it has, and
// its ROUND takes a place. The seat's own pass waits in line for that turn. An ask at the door is told to ask again: the turn runs without it, and its answer waits for its next ask.
import { toHex } from '../../arena-protocol/src/hash.js';

/** What the round's seats may answer together, in bytes, for the reading to be a small one. */
export const SMALL_READ_BYTES = 6 * 1048576;
/** And how many of `[ { , :` those answers may hold together: parsed, each costs memory whatever the bytes around it, and an honest row has one in 64 bytes or more. */
export const SMALL_READ_SHAPES = SMALL_READ_BYTES / 48;
/** How many answers wait for their asker, in all and per round.
 *  Only an escrow's closing asks at the door, and its losses are over the entries its table and its proofs name: an answer is no larger than those. */
export const ANSWERS_KEPT = 64, ANSWERS_OF_A_ROUND = 16;
/** The bound of ONE reading, for all its answers: `took(bytes, shapes)` counts and says why the reading ends, or null. `signal` aborts once it is `over`. */
export function smallRead(bytes = SMALL_READ_BYTES, shapes = SMALL_READ_SHAPES) {
  const stop = new AbortController();
  const end = () => { stop.abort(new DOMException('a long reading waits for its turn', 'AbortError')); return 'more than a small reading takes'; };
  return { signal: stop.signal, get over() { return stop.signal.aborted; }, took: (n, s = 0) => ((bytes -= n) < 0 || (shapes -= s) < 0 ? end() : null) };
}

/**
 * THE PLACES, one for each round while it waits or is read: `take(round, job, work)` puts the round at the end, and `work(reading)` runs with no bound when every earlier round is
 * done, one at a time, whoever still asks. A job that takes a round which `has` its place waits behind it and gets the round's next place, at the end again. `job` is the door's
 * (a string: ANSWERS_OF_A_ROUND - 1 of them wait behind a place, in the order they came) or the pass's own function, which goes before them and is called with what its turn
 * gave: a function that gives or throws the answer. The door's is kept for the job's next `answer(round, job)`, which takes it away: a refusal is handed out once, and nothing
 * here goes by time.
 */
export function onePlace({ kept = ANSWERS_KEPT, ofARound = ANSWERS_OF_A_ROUND } = {}) {
  const places = new Map();                        // round -> { job, work, then: job -> work }, in the order they came: the first is read
  const answers = new Map();                       // round and job -> { round, give }, the oldest first
  let running = false;
  const keep = (round, job, give) => {
    answers.set(`${round} ${job}`, { round, give });
    const ofIt = [...answers].filter(([, x]) => x.round === round);
    if (ofIt.length > ofARound) answers.delete(ofIt[0][0]);
    if (answers.size > kept) answers.delete(answers.keys().next().value);
  };
  const next = () => {
    if (running || !places.size) return;
    const [round, { job, work }] = places.entries().next().value;
    running = true;
    (async () => work(smallRead(Infinity, Infinity)))().then((got) => () => got, (e) => () => { throw e; }).then((give) => {
      running = false;
      const { then } = places.get(round), [behind] = then;
      places.delete(round);
      if (typeof job === 'function') job(give); else keep(round, job, give);
      if (behind) { then.delete(behind[0]); places.set(round, { job: behind[0], work: behind[1], then }); }
      next();
    });
  };
  const answer = (round, job) => {
    const a = answers.get(`${round} ${job}`);
    return answers.delete(`${round} ${job}`) ? a.give : null;
  };
  const take = (round, job, work) => {
    const place = places.get(round);
    if (!place) { places.set(round, { job, work, then: new Map() }); next(); }
    else if (typeof job === 'function') place.then = new Map([[job, work], ...place.then]);
    else if (place.job !== job && place.then.size < ofARound - 1 && !place.then.has(job)) place.then.set(job, work);
  };
  return { answer, has: (round) => places.has(round), take };
}

const places = onePlace();                         // this process has one heap, so one long reading
// every part of what is asked: two asks that differ in anything are two
const keyOf = (asked) => JSON.stringify(asked, (_, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Uint8Array ? toHex(v) : v instanceof Map || v instanceof Set ? [...v] : v));
/**
 * `work(reading)` run at once as a small reading of `round` (`reading` its bound, smallRead). Where it passes that, the round takes a place for `work`. The seat's own pass
 * (`asked` null) waits for that turn: the rounds in line when it came, once more where its own round had a place. An ask at the door is answered { ok: false, why } at once, as
 * is every ask for a round that has its place, and gets its turn's answer when the same `asked` asks next. `asked` is all that `work` depends on.
 */
export async function inItsTurn(round, asked, work, at = places) {
  const job = asked && keyOf(asked), kept = job && at.answer(round, job);
  if (kept) return kept();
  if (!at.has(round)) {
    const small = smallRead();
    try { return await work(small); } catch (e) { if (!small.over) throw e; }
  }
  if (!job) return (await new Promise((mine) => { at.take(round, mine, work); }))();
  at.take(round, job, work);
  return { ok: false, why: 'this round is a long reading and has its place: ask again' };
}
