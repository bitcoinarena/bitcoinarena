// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DRIVER INSIDE THE SANDBOX (spec §0A.6). This file is never imported by the node: core-sandbox.js reads
// its text and evaluates it INSIDE a core's sandbox, as the one module that imports the core ('arena:core'). It is the loop
// replay.js and the warm ghost ran on the core's adapter before, moved to where the core is: the node hands it a JSON
// string and reads a JSON string back, so no object of the node's is ever within the core's reach, and the core's own
// objects (its state, its arrays) never leave the sandbox.
//
// It imports nothing else and names no global the sandbox lacks: JSON, Map and arrays are the language's own.
import * as M from 'arena:core';
// RULED #4481 (kanban #4453): the sandbox's per-tick reset of a version-40 core's allocation count (a no-op count below 40)
import { tick, startBegins, mark, levelSeedBegins, counted } from 'arena:depth';
const tickBegins = tick;   // (replay's loop names its tick number `tick`)

const A = M.CORE || null;
// A DECIDE ADAPTER IS READ ONCE, AT LOAD, ON EVERY THREAD ALIKE (kanban #2730, #1489 r5-hosting-1): meta read D.name on the trial's kept
// thread before its decides, and the seat runs each decide on a fresh thread with no meta first - an adapter whose `name` getter set a flag its
// decide read answered good verdicts in the trial and nothing at the seat. Now its name and its decide function are taken here, when the
// module loads, on whichever thread that is - a getter (or a Proxy's trap) runs at the same point on the trial's thread and the seat's - and
// meta and decide only read what was taken. One that cannot be read is no adapter.
const D0 = M.DECIDE || null;
let D = null;
try {
  if (D0 && (typeof D0 === 'object' || typeof D0 === 'function')) {
    const name = D0.name, fn = D0.decide;
    D = { name: typeof name === 'string' ? name : name == null ? null : String(name), decide: typeof fn === 'function' ? (moves, config) => fn.call(D0, moves, config) : null };
  }
} catch { D = null; }
const states = new Map();
let nextId = 1;

/** A value out: bigints and byte arrays tagged, so the node reads back what the core said and not a lossy copy. */
const out = (v) => JSON.stringify(v === undefined ? null : v, (k, x) => {
  if (typeof x === 'bigint') return { $big: x.toString() };
  if (x instanceof Uint8Array) { let s = ''; for (const b of x) s += b.toString(16).padStart(2, '0'); return { $u8: s }; }
  return x;
});

// THE CORE'S FIELDS TOO (kanban #2808, #1489 r21-hosting-1; #2730 did not hold): meta read CORE's fields (name, RUN_TICKS, ...) only when meta
// was asked - on the trial's kept thread before any decide, never on the seat's fresh decide thread - so a CORE `name` getter still told the
// two apart. Everything meta answers is now read here, at load, on every thread alike; meta only hands back what was read (a read that threw
// throws again from meta, as before).
let META = null, META_ERROR = null;
try { META = readMeta(); } catch (e) { META_ERROR = e; }
function meta() {
  if (META_ERROR) throw META_ERROR;
  return { ...META };
}
function readMeta() {
  return {
    core: !!A, decide: !!(D && typeof D.decide === 'function'),
    name: A ? A.name : D ? D.name : null,
    RUN_TICKS: A && Number.isInteger(A.RUN_TICKS) ? A.RUN_TICKS : null,
    INPUT_WORDS: A && Number.isInteger(A.INPUT_WORDS) ? A.INPUT_WORDS : null,
    runTicks: !!(A && typeof A.runTicks === 'function'),
    runTicksFits: !!(A && typeof A.runTicksFits === 'function'),
    picture: !!(A && typeof A.picture === 'function'),
    start: !!(A && typeof A.start === 'function'),
    // kanban #3990: a core that derives its round's level seed (Orange Pill Run, ruling 12050 Q2), and its bot hold line (Q1)
    levelSeed: !!(A && typeof A.levelSeed === 'function'),
    // RULED #5219 4 / #5363 2: a version-40 core that derives its seed try by try (levelSeedTry); below 40 it is not read
    levelSeedTry: !!(A && counted() && typeof A.levelSeedTry === 'function'),
    botHoldAbove: A && Number.isFinite(A.BOT_HOLD_ABOVE) ? A.BOT_HOLD_ABOVE : null,
  };
}

/** A RUN'S START OPTIONS: its length, the unlocks of the items its entry plays with only when it names some, and its place in a
 * shared world only when it has one (kanban #828) - so a core that sells nothing is started exactly as before, and a core older
 * than the slot never reads it. */
// AND THE ROUND'S LEVEL only when it names one (kanban #3987: Orange Pill Run's day candles and level seed, the round's attested value) -
// a core that plays no level is started exactly as before.
const startOptions = (runTicks, items, slot, level) => ({ runTicks, ...(Array.isArray(items) && items.length ? { items } : {}), ...(Number.isInteger(slot) ? { slot } : {}),
  ...(level !== undefined && level !== null ? { level } : {}) });

/** REPLAY ONE RUN: the loop replay.js describes, here and nowhere else. The node checked the transcript before. */
// `hashAt` [tick]: the state hash at each, clamped to the run (kanban #1383: an AUDIT's tick hash takes the state at min(t, the run's last tick))
// THE RUN'S RESULT NEVER DEPENDS ON THE MARKS ASKED (kanban #4692): a core's stateHash (or a state the v40 walk reaches through a Proxy) may
// write the state, so a replay that called it at the marks' ticks scored the same inputs differently from the seats' close, which hands no
// marks - an objection or an audit replay of an honest committee's signed run held. When marks or hashAt are asked, the outcome, score,
// heat, bot, final hash and counts now come from a second run of the same inputs that asks none - the very loop the close runs - and the
// marked run answers only what it is for: the marks checked, where they diverged, the hashes asked and the pictures.
function replay(args) {
  const asks = (Array.isArray(args.marks) && args.marks.length) || (Array.isArray(args.hashAt) && args.hashAt.length);
  if (!asks) return replayOnce(args);
  const signed = replayOnce({ ...args, marks: [], pictures: [], hashAt: [] });
  const marked = replayOnce(args);
  return { ...signed, taken: marked.taken, checked: marked.checked, divergedAt: marked.divergedAt, hashes: marked.hashes };
}
function replayOnce({ seedWord, config, runTicks, items, slot, level, start, words, events: ev, marks, pictures, hashAt = [] }) {
  const want = new Map(marks);
  const wanted = new Set(pictures);
  const taken = [];
  const events = A.eventsOf(ev);
  startBegins();   // RULED #4483 Q1: the start's own bound
  const st = A.start(seedWord, config, startOptions(runTicks, items, slot, level));
  let checked = 0;
  let divergedAt = null;
  const atStart = want.get(start);
  if (atStart !== undefined) { mark(st, M); checked++; if (A.stateHash(st) !== atStart) divergedAt = start; }
  const last = start + words.length, hashWant = new Set((hashAt || []).map((t) => Math.max(start, Math.min(Number(t), last)))), hashes = [];
  if (hashWant.has(start)) { mark(st, M); hashes.push([start, A.stateHash(st)]); }
  for (let i = 0; i < words.length; i++) {
    const tick = start + i;
    tickBegins();
    events.before(st, tick);
    A.step(st, words[i]);
    if (wanted.has(tick) && typeof A.picture === 'function') taken.push({ tick, ...A.picture(st) });
    if (hashWant.has(tick + 1)) { mark(st, M); hashes.push([tick + 1, A.stateHash(st)]); }
    const at = want.get(tick + 1);
    if (at !== undefined) {
      mark(st, M);   // RULED #4483 Q2: the state walk at every mark
      checked++;
      if (A.stateHash(st) !== at && divergedAt === null) divergedAt = tick + 1;
    }
  }
  const ran = A.result(st);
  mark(st, M);   // and at the end of the call
  // kanban #3987: a core's bot score (Orange Pill Run's, §25A.8 "a rule of the core, replayed") comes back beside its score when it has one
  return { outcome: ran.outcome, score: ran.score, heat: ran.heat, ...(ran.bot !== undefined ? { bot: ran.bot } : {}), stateHash: A.stateHash(st), taken, count: events.count, checked, divergedAt, hashes, last };
}

/** THE WARM GHOST: a run kept here and stepped forward a slice at a time; the node holds only its number. */
function open({ seedWord, config, runTicks, items, slot, level }) {
  const id = nextId++;
  startBegins();
  states.set(id, A.start(seedWord, config, startOptions(runTicks, items, slot, level)));
  mark(states.get(id), M);
  return id;
}
function pose(id) {
  const st = states.get(id);
  return st && typeof A.picture === 'function' ? A.picture(st) : {};
}
function stepTo({ id, events: ev, from, words }) {
  const st = states.get(id);
  if (!st) throw new Error('no such run in this sandbox');
  const events = A.eventsOf(ev);
  for (let i = 0; i < words.length; i++) {
    tick();
    events.before(st, from + i);
    A.step(st, words[i]);
  }
  mark(st, M);
  return pose(id);
}

const OPS = {
  meta: () => meta(),
  runTicks: ({ config }) => A.runTicks(config),
  runTicksFits: ({ ticks }) => !!A.runTicksFits(ticks),
  replay,
  open,
  pose: ({ id }) => pose(id),
  stepTo,
  drop: ({ id }) => states.delete(id),
  decide: ({ moves, config }) => D.decide(moves, config),
  // kanban #3990: the level seed of a round's attested candles, by the core itself (null for a core without one)
  levelSeed,
  levelSeedTry,
};

// RULED #5219 (comment 15469, kanban #5144): THE LEVEL SEED IS A RUN START, REPEATED. At version 40 and later a core's levelSeed call is held
// as a whole to CORE_LEVEL_SEED_ALLOCS (20 x the start's 4 M) and the start's string growth, and what it keeps is walked at the end of the
// call (#4483 Q2). Below 40 levelSeed is asked exactly as before.
function levelSeed({ candles, roundId, config }) {
  if (!A || typeof A.levelSeed !== 'function') return null;
  levelSeedBegins();
  const got = A.levelSeed(candles, roundId, config);
  mark(null, M);   // RULED #5219 2: what the core keeps, at the end of the call
  return got;
}
// RULED #5219 4, #5363 2: ONE TRY of a version-40 core that exports levelSeedTry(candles, roundId, config, i), i = 0 .. 19, under the start's
// own bound (CORE_START_ALLOCS, CORE_START_STRING_BYTES) and the state walk at its end. The node asks the tries one by one, each a call of its
// own (level-seed.js deriveLevelSeed): the first answer that is not `none` is the seed, else try 0's.
function levelSeedTry({ candles, roundId, config, i }) {
  if (!A || !counted() || typeof A.levelSeedTry !== 'function') throw new Error('this core derives no level seed try by try');
  if (!Number.isInteger(i) || i < 0 || i >= 20) throw new Error('a level seed try is 0 .. 19');
  startBegins();
  const got = A.levelSeedTry(candles, roundId, config, i);
  mark(null, M);
  return got;
}

/** kanban #3558: read by core-host.js right after the load - a binding the driver's body reaches only when the core's top level finished
 *  (one awaiting a promise that never settles left the module 'evaluated' and the driver's body never run) */
export const LOADED = true;

/** THE ONE DOOR IN: an operation's name and its JSON; the answer as JSON. */
export function call(op, json) {
  const f = OPS[op];
  if (!f) throw new Error(`no operation ${op}`);
  return out(f(JSON.parse(json)));
}
