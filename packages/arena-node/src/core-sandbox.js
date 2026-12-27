// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SANDBOX A GAME'S CORE RUNS IN, AND THE ONLY WAY THIS NODE RUNS ONE (spec §0A.6).
//
// "It runs it only in the replay worker: no network, no file system, no clock, no randomness but the round's seed, the
// same integers on every machine." Before this a core was imported like any module of the node - in the replay worker,
// in the daemon's own thread (the registrations main.js loads, the packages plugin-package.js installs) and under the warm
// ghost - with every right the process has. Now every one of those loads comes here:
//
// 1. FILES, READ BY THE NODE. The node reads the core's files itself and checks them against the core's hash before a
//    line of it runs: a tree (every .js under `root`) or one file (sha256 of its bytes), by core-hash.js - the rule an app
//    takes from arena-sdk/core-hash (kanban #691). The core gets source text only; it never opens a file.
// 2. AN EMPTY CONTEXT. A fresh vm context with a global of its own (no node object behind it), code generation off (no eval, no Function, no
//    wasm). Before the core is evaluated its own intrinsics lose Date, Math.random, Intl, WebAssembly, SharedArrayBuffer,
//    Atomics, eval, Function, WeakRef, FinalizationRegistry and V8's own console; fetch, process, require, Buffer, timers,
//    performance and crypto are never there - a vm context does not have the node's globals.
// 3. THE LINKER IS THE GATE. Its modules are linked as vm.SourceTextModule (the core thread is started with --experimental-vm-modules; the node needs no flag): a relative
//    import resolves inside the hashed file set and nowhere else; node:*, package names, absolute paths and URLs are
//    refused, and with no importModuleDynamically an import() throws.
// 4. ONLY STRINGS CROSS. core-driver.js runs beside the core in the same sandbox and is called with an operation's name
//    and a JSON string; it answers a JSON string. No object of the node's is ever handed in.
// 5. A THREAD OF ITS OWN, WATCHED, IN A PROCESS OF ITS OWN. The sandbox is built in a worker thread per core (core-host.js), a V8 isolate of its own
//    that holds none of the node's memory - and since kanban #3557 that thread is not the seat's: it runs in the core process
//    (core-runner.js), which holds none of the seat's keys, reads none of its files and, where the machine has bubblewrap, has no
//    network and no file system but the node's own code (core-supervisor.js runnerCommand); the node waits for each answer against a deadline - blocked (Atomics.wait) in a
//    replay worker and for the warm ghost, and without blocking (Atomics.waitAsync, callAsync) where the seat's own thread asks
//    while it serves: decide, a round's run length (kanban #3556). Each core thread is started by this node thread's core supervisor (core-supervisor.js), a thread that is
//    never blocked: it hears the core thread's exit at once - a heap death wakes the node, not its deadline - and reads the
//    core thread's own memory every 2 ms while a call runs, ending the core before the backstop (kanban #1813: never
//    another thread's memory - one game's cores elsewhere in the process do not end another game's core). No vm timeout is used: one firing in
//    the node's own thread was measured aborting the whole process (node 24.15, "Assertion failed: (env_->execution_async_id())
//    == (0)").
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { C, ANSWERED, EXITED } from './core-supervisor.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { coreTree, coreRelPath, coreBytesHashHex } from './core-hash.js';
import { instrumentCore, coreBudget } from './core-depth.js';
import { compileApart } from './core-compile-apart.js';

// A VERDICT THAT ONLY RAN OUT OF TIME is marked where a deadline, the machine's signal or a lingering trial thread is seen, and the
// mark travels as data (kanban #7586): a core and a manifest write the text of a refusal, so no text is read for it.
export const timeError = (message, outOfTime = true) => Object.assign(new Error(message), { outOfTime });

/** The longest a replay may run: a whole replay of the longest run (10800 ticks) is a few seconds; this is the ceiling. kanban #5405:
 *  ARENA_CALL_MS sets it for a test (a rule switch: regtest and devnet only), so a spinning core is ended in seconds, not two minutes. */
export const CALL_MS = /^\d{4,6}$/.test(String(process.env.ARENA_CALL_MS || '')) ? Number(process.env.ARENA_CALL_MS) : 120000;
/** kanban #5838 (spec ruling (b), a local resource choice): a replay of a core this seat's pool struck at a limit before runs under
 *  a quarter of CALL_MS - 30 s, which an honest long replay (8-9 s measured under load) still fits. Derived, so ARENA_CALL_MS scales it. */
export const STRUCK_CALL_MS = Math.floor(CALL_MS / 4);
/** A warm ghost catching up (stepTo) in the node's own thread, which waits on it: less. kanban #3556 (RCE audit #3552): it was 30 s, and
 *  a core spinning on chosen inputs held the seat's thread that long per call; a step is at most ghosts.js STEP_BUDGET (150) ticks,
 *  about 60 ms for the truck. */
export const STEP_MS = 1000;
/** kanban #3556: HOW OFTEN the warm ghost of one core may miss its deadline in the seat's thread before its ghosts are refused there
 *  (until that core is loaded again: the idle sweep, a restart). The ghosts are pictures nobody signs; each miss held the thread. */
export const KEPT_MISSES_MAX = 2;
/** Everything else the node asks a core (meta, run length, decide, a pose): a moment. */
export const ASK_MS = 2000;
/** kanban #3883 (bypass of #3556): A WARM GHOST THAT ANSWERS JUST INSIDE ITS DEADLINE never missed, and held the seat's thread ~650 ms
 *  per picture without end. Now, misses or not, what each of one core's KEPT asks held the seat's thread beyond KEPT_FREE_MS counts,
 *  at most KEPT_SLOW_MS of it in any KEPT_WINDOW_MS: an ask's deadline is cut to what is left (plus KEPT_FREE_MS), and asks are
 *  refused while nothing is left. Measured, an honest truck's ghost: 3880 asks, p99 4 ms, the longest 119 ms (its first open).
 *  (A cap on the total share was tried and refused an honest catch-up burst - a viewer arriving late - so many short asks are not
 *  bounded here; each is bounded by KEPT_FREE_MS.) */
export const KEPT_FREE_MS = 100;
/** kanban #5377: AN HONEST CATCH-UP ON A SLOW MACHINE IS NOT THE #3883 GHOST. A stepTo that steps many ticks at once (a late viewer:
 *  ghosts.js steps at most STEP_BUDGET 150 a picture) is free for KEPT_TICK_FREE_MS per tick it steps, when that is more than
 *  KEPT_FREE_MS. On a slow CI runner or a loaded seat the truck's 150-tick step took >100 ms, every step of a 6000-tick catch-up was
 *  charged, a later step's deadline was cut to ~227 ms and missed, and the warm ghost ended. Per published tick this is far less than
 *  the KEPT_FREE_MS a live picture of ONE tick is already free for (3 ms against 100 ms), and the ticks a ghost can step are the ones
 *  its driver published, so a core gains nothing over the live case; the picture-only asks (pose, open, drop) and a one-tick stepTo keep
 *  KEPT_FREE_MS. Counted up to KEPT_TICKS_MAX ticks an ask (STEP_BUDGET), so no caller's larger step buys more. */
export const KEPT_TICK_FREE_MS = 3;
export const KEPT_TICKS_MAX = 150;
export const KEPT_SLOW_MS = ASK_MS;
export const KEPT_WINDOW_MS = 60000;
/** Loading a core: its thread started and its modules' top level evaluated. */
export const LOAD_MS = 10000;
// ITS MEMORY (spec §0A.6): time alone did not bound it - measured, a core that allocated in a loop took the node
// to 2.9 GB before a 20 s deadline ended it. Three limits, each measured on the card:
/** The bytes of typed arrays and ArrayBuffers alive in one core's sandbox (core-host.js counts them; the core's real need
 *  is 0.28 MB for a whole 10800-tick replay, so 64 MB is about 228 times it). */
export const ARRAY_BUDGET = 64 * 1024 * 1024;
/** The V8 heap of the core's thread: its arrays, objects and strings. Past it while the core RUNS, only that thread dies.
 *  Past it while V8 COMPILES the core (vm.SourceTextModule in core-host.js), V8 cannot stop: it aborts the whole node
 *  process (kanban #3067, #3386). Only the bounds checked before the compile keep a core under it there:
 *  CORE_SOURCE_MAX, CORE_FUNCTIONS_MAX, CORE_TOKENS_MAX and CORE_INSTRUMENTED_MAX in core-depth.js. */
export const HEAP_LIMITS = Object.freeze({ maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 });
/** THE BACKSTOP: how far one core's own thread may grow while one call into it runs - read every 2 ms by the core supervisor
 *  (kanban #1813: its own isolate's memory, not the process's, which other games' cores share). */
export const RSS_BACKSTOP = 512 * 1024 * 1024;
/** THE LONGEST ANSWER a core may give one call, in characters (kanban #1691): the node copies it into its own thread and
 *  parses it there, where no limit of the core's thread applies. A replay's answer is a few kB (three truck words a picture);
 *  4 MB parses in well under ASK_MS. core-host.js refuses a longer one before it is posted, and the node again before it is read. */
export const ANSWER_MAX = 4 * 1024 * 1024;
/** THE LONGEST FAILURE TEXT (kanban #2165, #2232, #2304; refute of #1691): core-host.js cuts the core's own message to 1 kB
 *  before posting it; with the host's own prefix a `why` is far below this. Anything else - not a string, or longer - is never
 *  thrown into the node: the core is ended, and a fixed text says so. */
export const WHY_MAX = 4096;
const whyBounded = (why) => typeof why === 'string' && why.length <= WHY_MAX;
/** The supervisor ends a core this far below the backstop: it reads the process every 2 ms, and a core allocating at full
 *  speed keeps going for the moments its isolate takes to stop (measured on the card). */
const BACKSTOP_MARGIN_MB = 96;
/** After a core is ended: how long the node waits for its supervisor to say the thread is gone. */
const EXIT_WAIT_MS = 3000;
/** A load with ONE ABSOLUTE DEADLINE (`until`, the plugin trial) waits for its thread's end at most this far past it (kanban
 *  #1880, #1913): an idle thread is gone in a few ms, and one in an uninterruptible builtin is not waited for (see `lingering`). */
const UNTIL_EXIT_GRACE_MS = 100;
// THREADS ENDED BUT NOT YET GONE (kanban #1880, #1913): a core inside ONE long builtin (a sort, a parse) does not take V8's
// TerminateExecution until the builtin returns, so end() waiting EXIT_WAIT_MS held the seat's thread past a deadline the caller
// set - twice, once in the deadline's end() and once in the caller's. A load with `until` does not wait past it: the supervisor
// has been told to end the thread (it dies the moment the builtin returns, inside its heap limits), and it is kept here by its
// load's name, so a caller can refuse to start another while one still lingers (plugin-trial.js).
const lingering = new Set();
/** How many ended core threads named `name` (every one when null) are not yet gone. */
export function lingeringCores(name = null) {
  let n = 0;
  for (const l of [...lingering]) {
    if (Atomics.load(l.ctrl, C.STATE) === EXITED) { lingering.delete(l); continue; }
    if (name === null || l.name === name) n++;
  }
  return n;
}
// kanban #5381: a day game's levelSeed is asked once per round and kept; under seat load an honest search passed ASK_MS (2 s) and the
// timeout ended the core's thread for every later call of that game on the seat (OPR entries unanswered all day) - it gets LOAD_MS
const DEADLINE = { replay: 'callMs', stepTo: 'stepMs', levelSeed: 'loadMs' };

/** A core's files as core-hash.js hashes a tree (the rule an app takes from arena-sdk/core-hash, kanban #691): the hash, and each file's text by path. */
function treeOf(root) {
  const { hash, files } = coreTree(root);
  return { hash, files: new Map([...files].map(([rel, bytes]) => [rel, bytes.toString('utf8')])) };
}

/**
 * THE CORE'S FILES, READ AND CHECKED BY THE NODE: `root` (a directory URL or path) means a tree hashed as a whole, else
 * the one file `url` names, hashed alone. `sourceHash` when the core's name is not its files' hash (the truck before the
 * 82/90 fork runs 2069b4c2's files), else `hash`. Answers the files by path and the entry's path among them.
 */
/** The entry name of every single-file core, in the plugin trial and at the seat alike (kanban #1694). */
export const SINGLE_ENTRY = 'core.mjs';
export function coreFiles(core) {
  if (!core || typeof core.url !== 'string') throw new Error('that core names no file to load');
  const entryPath = fileURLToPath(core.url);
  const want = String(core.sourceHash || core.hash || '').toLowerCase();
  if (core.root) {
    const root = core.root instanceof URL || String(core.root).startsWith('file:') ? fileURLToPath(core.root) : String(core.root);
    const { hash, files } = treeOf(root);
    if (hash !== want) throw new Error(`core ${String(core.hash).slice(0, 16)}: its files hash to ${hash.slice(0, 16)}, not ${want.slice(0, 16)}`);
    const entry = coreRelPath(root, entryPath);
    if (!files.has(entry)) throw new Error(`core ${String(core.hash).slice(0, 16)}: its entry ${entry} is not one of its files`);
    return { files, entry };
  }
  const bytes = readFileSync(entryPath);
  const hash = coreBytesHashHex(bytes);
  if (hash !== want) throw new Error(`core ${String(core.hash).slice(0, 16)}: its file hashes to ${hash.slice(0, 16)}, not ${want.slice(0, 16)}`);
  // ONE NAME FOR EVERY SINGLE-FILE CORE (kanban #1694): the module's identifier was its file name ('core-<hash>.mjs' as
  // installed, 'core.mjs' in the plugin trial), and V8's stack text names it - so an adapter could read where it ran and
  // pass the trial, then spin at load in the seat's thread. Now the trial and every seat load it as SINGLE_ENTRY.
  return { files: new Map([[SINGLE_ENTRY, bytes.toString('utf8')]]), entry: SINGLE_ENTRY };
}

/** THE LONGEST BIGINT a core may answer, in characters (kanban #3558): BigInt() of a core's digits runs in this thread, where no limit
 *  of the core's applies - 4 MB of them cost the seat about 1 s per decide (measured 854 ms). A 256-bit number is 78 digits. */
export const BIG_DIGITS_MAX = 256;
/** THE MOST BYTES one core answer may carry as {"$u8": hex}, all its $u8 values together (kanban #3841, bypass of #3558): the
 *  sibling of BIG_DIGITS_MAX. The revive ran match(/../g) and parseInt over the core's hex in this thread with no bound - a decide
 *  answering 4 MB of hex held the seat 168 ms (measured, 2 MB of bytes nobody asked for). A state hash is 32 bytes and a replay's
 *  answer a few kB; past this budget the answer is refused, and the hex is read natively (Buffer), never pair by pair. */
export const U8_BYTES_MAX = 256 * 1024;
const HEX = /^(?:[0-9a-fA-F]{2})*$/;
/** THE LONGEST DECIDE ANSWER, in characters (kanban #4140, audit #4138): a verdict per key asked ({ key: 'WIN' | 'DRAW' | 'LOSS' }), for 16
 *  players under 2 kB. revive() runs JSON.parse's reviver once per value in the seat's own thread, so a decide answer padded with 2 M values
 *  inside ANSWER_MAX held it ~1 s at every close of the game's rounds. A longer decide answer is refused before it is parsed. */
export const DECIDE_ANSWER_MAX = 16 * 1024;
/** THE LONGEST RUN LENGTH ANSWER, in characters (kanban #4231, audit #4138): runTicks answers an integer and runTicksFits a boolean. A
 *  runTicks answering a ~4 MB array passed the plugin trial, and its kept JSON was revived again on the seat's thread at every POST /round
 *  naming the game (~0.9 s each, twice with round.open). A longer answer is refused before it is parsed, at the trial and at the seat. */
export const RUN_LENGTH_ANSWER_MAX = 64;
/** THE LONGEST LEVEL SEED ANSWER, in characters (kanban #4797, audit c2-game-play #2): levelSeed answers { seed, k, none } - under 64
 *  characters. A day game's levelSeed padded with ~2 M values inside ANSWER_MAX was revived on the seat's thread at every pluginForRound of a
 *  day round and every stranger's GET /day-board, ~1.1 s each, again every 5 s. A longer answer is refused before it is parsed. */
export const LEVEL_SEED_ANSWER_MAX = 256;
/** THE LONGEST META ANSWER, in characters (kanban #5398, audit r41-hosting-2): a short name, a few flags and integers - under 512 characters.
 *  meta is asked at every load of a core (registration, start, after each idle sweep, the day board), and a core whose name was a 1.5 M-value
 *  array was revived on the seat's thread each time (~0.9 s). The driver now hands a short string name; a longer answer is refused unparsed. */
export const META_ANSWER_MAX = 4 * 1024;
const ANSWER_MAX_OF = { meta: META_ANSWER_MAX, decide: DECIDE_ANSWER_MAX, runTicks: RUN_LENGTH_ANSWER_MAX, runTicksFits: RUN_LENGTH_ANSWER_MAX, levelSeed: LEVEL_SEED_ANSWER_MAX };
const reviveFor = (op, s) => {
  const max = ANSWER_MAX_OF[op];
  if (max !== undefined && typeof s === 'string' && s.length > max) throw new Error(`the core answered ${op} with ${s.length} characters, and a ${op} answer has at most ${max}`);
  return revive(s);
};
/** Reads back a driver answer: tagged bigints and bytes restored. */
const revive = (s) => {
  let u8Bytes = 0; // kanban #3841: $u8 bytes revived so far in THIS answer
  return JSON.parse(s, (k, x) => {
    if (x && typeof x === 'object' && !Array.isArray(x)) {
      if (typeof x.$big === 'string' && Object.keys(x).length === 1) {
        if (x.$big.length > BIG_DIGITS_MAX) throw new Error(`the core answered a $big of ${x.$big.length} characters, and a core's bigint has at most ${BIG_DIGITS_MAX} digits`);
        return BigInt(x.$big);
      }
      if (typeof x.$u8 === 'string' && Object.keys(x).length === 1) {
        // kanban #3841: bounded (all of this answer's $u8 together) before any work on it, and only whole hex pairs taken
        u8Bytes += x.$u8.length / 2;
        if (u8Bytes > U8_BYTES_MAX) throw new Error(`the core answered more than ${U8_BYTES_MAX} bytes as $u8 in one answer`);
        if (!HEX.test(x.$u8)) throw new Error('the core answered a $u8 that is not whole hex bytes');
        const b = Buffer.from(x.$u8, 'hex');
        return new Uint8Array(b.buffer, b.byteOffset, b.length).slice();
      }
    }
    return x;
  });
};

/** A JSON-able copy of what the node hands in: bytes as arrays of numbers, bigints refused (the core takes integers). */
const plain = (v) => JSON.stringify(v === undefined ? null : v, (k, x) => (ArrayBuffer.isView(x) ? Array.from(x) : typeof x === 'bigint' ? Number(x) : x));

/**
 * LOAD ONE CORE INTO A SANDBOX OF ITS OWN, in a thread of its own, from its files (read and checked above). Answers
 * { call(op, input), meta }: `call` hands the driver a JSON copy of `input`, waits for its answer against the op's deadline
 * and answers it revived. A core that does not load (an import outside its files, a top level that throws or does not stop)
 * is refused here, before it is ever asked anything; a core that misses a deadline is ended and refused from then on.
 */
/** THE SUPERVISOR of this thread's core threads (core-supervisor.js), started with the first core: a thread that is never
 *  blocked, so it hears each core thread's exit at once and reads the process's memory every 2 ms while a call runs. */
let supervisor = null;
function supervisorOf() {
  if (!supervisor) {
    // no flags of the process (the core thread names its own): a worker refuses --input-type, and a node started with
    // `node --input-type=module -e` lost its supervisor and waited out every core's load deadline
    const worker = new Worker(new URL('./core-supervisor.js', import.meta.url), { env: {}, workerData: { arenaCoreSupervisor: true, coreProcess: process.env.ARENA_CORE_PROCESS || 'auto' },
      execArgv: [] });
    worker.unref();
    worker.on('error', (e) => { console.log(`[sandbox] the core supervisor failed: ${e && e.message}`); supervisor = null; });
    const { port1, port2 } = new MessageChannel();
    port1.unref();
    worker.postMessage({ type: 'report', port: port2 }, [port2]);
    supervisor = { worker, deaths: port1, said: new Map(), live: new Set(), next: 1 };
  }
  return supervisor;
}
/**
 * kanban #6772: A THREAD THAT LOADED CORES AND IS ABOUT TO END CALLS THIS FIRST. Its supervisor, and with it the core
 * processes, end with it, and a child whose exit that thread never saw stays a zombie (one per core of every replay
 * worker). Ends this thread's core processes and waits, at most `ms`, until their exits are seen; true when they were.
 * The cores loaded in this thread answer no more.
 */
export function endCoreProcesses(ms = EXIT_WAIT_MS) {
  if (!supervisor) return true;
  const done = new Int32Array(new SharedArrayBuffer(4));
  supervisor.worker.postMessage({ type: 'close', done: done.buffer });
  Atomics.wait(done, 0, 0, ms);
  return Atomics.load(done, 0) === 1;
}
/** Why a core's thread exited, as its supervisor reported it (a heap death says ERR_WORKER_OUT_OF_MEMORY). */
function deathOf(sup, id) {
  drainDeaths(sup);
  const d = sup.said.get(id); sup.said.delete(id);
  return d || null;
}
// ONLY THE REPORTS OF THREADS NOT YET ENDED ARE KEPT (kanban #4155, audit #4138 q90-longrun-hosting-1): the supervisor reports every
// exit, and every signed call ends its thread, but only deathOf read the port - the reports piled up in its queue and, after the first
// death, in sup.said for the life of the seat (one per core call ever made). The port is read at each end too, and a report of a
// thread already ended is dropped.
function drainDeaths(sup) {
  for (let m = receiveMessageOnPort(sup.deaths); m; m = receiveMessageOnPort(sup.deaths)) if (sup.live.has(m.message.id)) sup.said.set(m.message.id, m.message);
}

/** ONE CORE THREAD (core-host.js), started by this thread's supervisor and loaded: { call(op, input, within) answering the
 *  driver's JSON, end(why), lastEnd, highWaterMb }. Throws when the core does not load. */
function startThread(files, opts) {
  const t = spawnThread(files, opts);
  t.meta = t.load();
  return t;
}
/** THE SAME THREAD, ITS LOAD WAITED FOR WITHOUT BLOCKING this thread (kanban #3556): resolves to the same handle, whose
 *  callAsync and endAsync wait the same way. */
async function startThreadAsync(files, opts) {
  const t = spawnThread(files, opts);
  await t.loadAsync();
  return t;
}

// kanban #3556 (RCE audit #3552): EVERY WAIT ON A CORE THREAD IS WRITTEN ONCE, as a generator that yields what it waits for
// ([the value ctrl[STATE] holds, ms]); `blocking` waits with Atomics.wait - the replay worker, the plugin trial, the warm ghost -
// and `waiting` with Atomics.waitAsync, so the seat's own thread goes on serving while a core runs (decide, a run length asked
// at POST /round). The deadlines, the backstop and every refusal are the same in both.
function blocking(ctrl, g) {
  for (let r = g.next(); ; r = g.next()) { if (r.done) return r.value; Atomics.wait(ctrl, C.STATE, r.value[0], r.value[1]); }
}
async function waiting(ctrl, g) {
  for (let r = g.next(); ; r = g.next()) {
    if (r.done) return r.value;
    const w = Atomics.waitAsync(ctrl, C.STATE, r.value[0], r.value[1]);
    if (w.async) await w.value;
  }
}

/** kanban #3732: THE CORE PROCESS A CORE'S THREAD RUNS IN is its files' own (core-supervisor.js): this key, the sha256 of its entry and
 *  every file by path, worked out once per file set. Two loads of the same files share a process; another core never does. */
const groups = new WeakMap();
function groupOf(files, entry) {
  let byEntry = groups.get(files);
  if (!byEntry) { byEntry = new Map(); groups.set(files, byEntry); }
  let g = byEntry.get(entry);
  if (!g) {
    const h = createHash('sha256').update(String(entry)).update('\0');
    for (const [rel, text] of [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) h.update(String(rel)).update('\0').update(String(text)).update('\0');
    g = h.digest('hex');
    byEntry.set(entry, g);
  }
  return g;
}

function spawnThread({ files, entry }, { callMs, stepMs, askMs, loadMs, name, arrayBudget, liveCap, heap, rssBackstop, answerMax = ANSWER_MAX, until = null, lingerAs = null, loadUntil = null, v40 = false }) {
  // `lingerAs`: the label an ended, not yet gone thread is kept under for lingeringCores (the plugin trial's, kanban #1880) - never
  // the core's own name, which stays the seat's (kanban #1694)
  // `until` (kanban #1719, #1538): ONE ABSOLUTE DEADLINE (a Date.now() time) for the load AND the meta ask loadCore makes
  // itself - the plugin trial gives load, meta and every decide call one TRIAL_MS in total; meta reads DECIDE's fields, which
  // may be getters, so without it load + meta held the seat's thread up to loadMs + askMs
  // `loadUntil` (kanban #2058, #2078): the same one deadline for the load and its meta ask ONLY - the first load of a core a seat
  // has just adopted (plugin-package.js registrationFromPackage) is bounded like the trial, and the box it gives is kept with
  // the installed core's own deadlines from then on
  let loading = true;
  const by = () => Math.min(Number.isFinite(until) ? until : Infinity, loading && Number.isFinite(loadUntil) ? loadUntil : Infinity);
  const leftOf = (ms) => (Number.isFinite(by()) ? Math.max(1, Math.min(ms, by() - Date.now())) : ms);
  const sup = supervisorOf();
  const id = sup.next++;
  sup.live.add(id);
  const ctrl = new Int32Array(new SharedArrayBuffer(8 * 4));
  Atomics.store(ctrl, C.FROM_MB, -1);   // kanban #1813: the core thread writes its own figure when its load or a call begins
  const { port1, port2 } = new MessageChannel();
  port1.unref();
  // THE TRIGGER sits BACKSTOP_MARGIN below the backstop: sampled every 2 ms, and the core keeps allocating until its isolate
  // stops, so the line it must never cross is the backstop itself, not the trigger
  const triggerMb = Math.max(1, Math.round(rssBackstop / 1048576) - BACKSTOP_MARGIN_MB);
  sup.worker.postMessage({ type: 'spawn', id, group: groupOf(files, entry), files: [...files], entry, name, port: port2, ctrl: ctrl.buffer, arrayBudget, liveCap,
    answerMax, heap: { ...heap }, triggerMb, v40: v40 === true }, [port2]);
  let ended = null;
  let lastEnd = null;
  const rssMb = () => Math.round(process.memoryUsage.rss() / 1048576);
  /** THE THREAD'S OWN END, read from its supervisor: why it exited, and the call's high-water. */
  const gone = () => Atomics.load(ctrl, C.STATE) === EXITED;
  /** END THE CORE'S THREAD and wait - in slices - for its supervisor to say the thread is gone: what it held goes with it,
   *  before the node answers. At most EXIT_WAIT_MS. */
  // ONCE ONLY, AND NEVER PAST `until` + UNTIL_EXIT_GRACE_MS (kanban #1880, #1913): a second end() (the caller's, after the
  // deadline's own) does not wait again, and a thread still inside a builtin is left to its supervisor (`lingering`)
  function* endG(why) {
    if (ended) return;
    ended = why;
    const t0 = Date.now();
    const waitMs = Number.isFinite(by()) ? Math.max(0, Math.min(EXIT_WAIT_MS, by() + UNTIL_EXIT_GRACE_MS - t0)) : EXIT_WAIT_MS;
    if (!gone()) sup.worker.postMessage({ type: 'end', id });
    while (!gone() && Date.now() - t0 < waitMs) yield [Atomics.load(ctrl, C.STATE), Math.max(1, Math.min(10, waitMs - (Date.now() - t0)))];
    if (!gone()) lingering.add({ ctrl, name: lingerAs || name });
    lastEnd = { exitMs: Date.now() - t0, exited: gone(), rssMb: rssMb(), highMb: Atomics.load(ctrl, C.HIGH_MB) };
    Atomics.store(ctrl, C.CALL, 0);
    sup.live.delete(id); sup.said.delete(id); drainDeaths(sup);
  }
  /** Wait for the core thread's next answer, or its end: the deadline, its supervisor's backstop, its exit. */
  function* waitG(ms, what) {
    Atomics.store(ctrl, C.HIGH_MB, 0);
    Atomics.store(ctrl, C.CALL, 1);
    const until = Date.now() + ms;
    let state = Atomics.load(ctrl, C.STATE);
    while (state === 0) {
      const left = until - Date.now();
      if (left <= 0) break;
      yield [0, left];
      state = Atomics.load(ctrl, C.STATE);
    }
    if (state === ANSWERED) {
      Atomics.store(ctrl, C.CALL, 0);
      Atomics.store(ctrl, C.STATE, 0);
      const got = receiveMessageOnPort(port1);
      if (!got) { yield* endG('the core thread answered nothing'); throw new Error(ended); }
      return got.message;
    }
    if (state === EXITED) {
      // THE THREAD IS GONE BEFORE ITS ANSWER: the supervisor's backstop ended it, or it died (its heap limit)
      const caught = Atomics.load(ctrl, C.CAUGHT);
      const d = deathOf(sup, id);
      yield* endG(caught
        ? `the core grew this node by ${caught} MB in ${what}, and a call may grow it by at most ${Math.round(rssBackstop / 1048576)} MB: its thread was ended at ${triggerMb} MB, and it is not run again`
        // kanban #2549: the death's text is the core's own (its error event's code or message) - bounded like every other failure text
        : `the core's thread died in ${what}${d && d.error ? ` (${d.error === 'ERR_WORKER_OUT_OF_MEMORY' ? 'out of its heap' : String(d.error).slice(0, 512)})` : ''}: it is not run again`);
      throw new Error(ended);
    }
    yield* endG(`the core did not stop within ${ms} ms (${what}): its thread was ended, and it is not run again`);
    throw timeError(ended);
  }
  function* loadG() {
    const loaded = yield* waitG(leftOf(loadMs), 'loading');
    loading = false;   // (kanban #2058) the load's own bound ends with the load
    // kanban #2165, #2232, #2304: a failure text past WHY_MAX (or not a string) is never thrown into the node
    if (!loaded.ok) { const why = whyBounded(loaded.why) ? loaded.why : `the core failed while loading with a message longer than ${WHY_MAX} characters`; yield* endG(why); throw new Error(why); }
    return loaded.meta;
  }

  // `within`: a shorter deadline for this one call (kanban #1538: the plugin trial run gives all its calls one deadline in total)
  function* callG(op, input = {}, within = null) {
    if (ended) throw new Error(ended);
    // kanban #1813: unknown until the core thread writes its own memory as it takes this call (before the post: never stale)
    Atomics.store(ctrl, C.FROM_MB, -1);
    port1.postMessage({ op: String(op), json: plain(input) });
    const ms = Number.isFinite(within) ? Math.max(1, Math.min(within, { callMs, stepMs, askMs, loadMs }[DEADLINE[op] || 'askMs'])) : { callMs, stepMs, askMs, loadMs }[DEADLINE[op] || 'askMs'];
    const a = yield* waitG(ms, op);
    // kanban #2165, #2232, #2304: a failure text past WHY_MAX (or not a string) is never thrown into the node - a bounded one is
    if (!a.ok && !whyBounded(a.why)) throw new Error(`the core failed in ${op} with a message longer than ${WHY_MAX} characters`);
    // A CALL PAST ITS ARRAY BUDGET FAILS, AND ONLY THAT CALL (kanban #1721, #1792, #1831): core-host.js drops the context it
    // ran in - the core cannot catch the refusal and keep what it held. Ending the core here made every later call on this
    // seat fail ("it is not run again") while a seat that never ran that input answered them: the seat's history again.
    // kanban #1691: past its answer size the core is ended, as core-host.js does - and an answer that is not a string of at most
    // ANSWER_MAX characters is never parsed in this thread
    if (!a.ok && /its answer was longer than/.test(a.why)) { yield* endG(`${a.why}: its thread was ended, and it is not run again`); throw new Error(ended); }
    if (!a.ok) throw new Error(a.why);
    if (typeof a.json !== 'string' || a.json.length > answerMax) { yield* endG(`the core answered ${op} with more than ${answerMax} characters: its thread was ended, and it is not run again`); throw new Error(ended); }
    return a.json;
  }
  return {
    load: () => blocking(ctrl, loadG()), loadAsync: () => waiting(ctrl, loadG()),
    call: (op, input, within) => blocking(ctrl, callG(op, input, within)), callAsync: (op, input, within) => waiting(ctrl, callG(op, input, within)),
    end: (why) => blocking(ctrl, endG(why)), endAsync: (why) => waiting(ctrl, endG(why)),
    ended: () => ended, lastEnd: () => lastEnd, highWaterMb: () => Atomics.load(ctrl, C.HIGH_MB),
  };
}

/** The warm ghost's operations: a run kept in the core between calls. Nobody signs what they answer. */
const KEPT = new Set(['open', 'pose', 'stepTo', 'drop']);
/** The small asks whose answer is kept by input: a call on a thread of its own answers from the core's files and the input alone. */
const PURE = new Set(['meta', 'runTicks', 'runTicksFits']);
const PURE_MAX = 4096;

/**
 * LOAD ONE CORE INTO A SANDBOX OF ITS OWN, in a thread of its own, from its files (read and checked above). Answers
 * { call(op, input), meta }: `call` hands the driver a JSON copy of `input`, waits for its answer against the op's deadline
 * and answers it revived. A core that does not load (an import outside its files, a top level that throws or does not stop)
 * is refused here, before it is ever asked anything. A call on a thread of its own that misses its deadline, dies of its
 * heap limit or grows this process past the backstop fails alone: that thread is ended - the node waits for it to be gone -
 * and the next call gets a fresh one (kanban #2008). On the kept thread (KEPT, `oneThread`) the same ends the core, and it
 * is refused from then on. A call past its array budget fails alone.
 *
 * EVERY CALL THE NODE SIGNS ON IS ANSWERED BY A THREAD STARTED FOR IT (kanban #1721, #1792, #1831): meta, runTicks,
 * runTicksFits, replay and decide each run on a core thread loaded from the core's files for that one call and ended after
 * it, so the answer is a function of the files and the input alone. kanban #5154, measured 2026-12-18 on a loaded test machine (load
 * 8-12, node 24, medians of 8-10, the truck's 450 KB, no bubblewrap): starting and loading one such thread is about 25 ms (18 to the
 * thread's first line - the core process starts a worker, ~9 ms bare - then lockdown 1, compile + link 3.5, top level 1.3), its first
 * call pays V8's lazy compile of what it runs (a one-tick replay 9-12 ms), the end 3.5 ms: a signed call 34 ms, 39 ms under the
 * version-40 count. A core's first load in a process (instrument 25-36 ms, compile apart 28 ms, its core process) is 80-140 ms.
 * The ~470 ms of #5138 was not seen again; core-start-5154.test.js bounds it. Before,
 * one thread served a core's whole life: a core that counted its calls in a module variable answered the same call 10 on
 * a fresh thread and 9 after one call (measured), and the arrays an earlier call dropped decided whether a later one was
 * ended - a seat's answer to a round depended on which rounds it had replayed before, and when. The long-lived thread
 * loaded here serves only the warm ghost (KEPT), whose answers nobody signs - and every call with `oneThread` (the
 * plugin trial, which wants to see what an adapter keeps across calls). The small asks (PURE) are answered once per input.
 */
export function loadCore({ files, entry }, { callMs = CALL_MS, stepMs = STEP_MS, askMs = ASK_MS, loadMs = LOAD_MS, name = entry,
  arrayBudget = ARRAY_BUDGET, liveCap = 0, oneThread = false, heap = HEAP_LIMITS, rssBackstop = RSS_BACKSTOP, answerMax = ANSWER_MAX, until = null, lingerAs = null, loadUntil = null,
  budget = coreBudget(), v40 = false, oneReplay = false } = {}) {
  // answerMax (kanban #1691), until (kanban #1719), lingerAs (kanban #1880) and loadUntil (kanban #2058) reach every thread this core starts
  // v40 (kanban #4453, ruling #4445 items 2-3, #4446 (b)): a core named by a manifest that requires protocol 40 or later - instrumented with the
  // per-call allocation count and the engine's errors replaced (core-depth.js), in every thread it starts
  v40 = v40 === true;
  const opts = { callMs, stepMs, askMs, loadMs, name, arrayBudget, liveCap, heap, rssBackstop, answerMax, until, lingerAs, loadUntil, v40 };
  // THE DEPTH LIMIT, INJECTED AT LOAD (kanban #2220, #2476; core-depth.js): every file the core's threads compile counts its call
  // depth, so no thread - the kept one, a call's own, a seat's or a reload's - answers by where V8's stack overflowed
  // kanban #3052, #3067: one budget for all of the core's files - bytes and functions - before any of them is instrumented or compiled
  // (`budget`: the bounds; a test raises them to reach a compile the bounds would have refused, kanban #3389)
  files = new Map([...files].map(([rel, text]) => [rel, instrumentCore(text, rel, budget, { v40 })]));
  const leftOf = (ms) => (Number.isFinite(until) ? Math.max(1, Math.min(ms, until - Date.now())) : ms);
  // kanban #3389: COMPILED IN A PROCESS OF ITS OWN FIRST (core-compile-apart.js) - a heap overrun while V8 compiles aborts the
  // process it happens in, so it happens in the child, and the core is refused here, before a thread of the seat compiles it
  {
    const loadBy = Math.min(Number.isFinite(until) ? until : Infinity, Number.isFinite(loadUntil) ? loadUntil : Infinity);
    const apart = compileApart(files, heap, Number.isFinite(loadBy) ? Math.max(1, Math.min(loadMs, loadBy - Date.now())) : loadMs);
    if (!apart.ok) throw timeError(apart.why, apart.outOfTime === true);
  }
  let kept = startThread({ files, entry }, opts);
  // `oneReplay` (kanban #7737): a replay worker loads the core for one replay, so the thread that loaded it runs that replay instead of a
  // second one. Only while nothing was asked of it: its description came with the load (core-host.js metaOf), so the replay finds the
  // core as on any thread started for it. Every later replay starts its own
  let unasked = oneReplay && !oneThread && typeof kept.meta === 'string';
  let ended = null;
  let last = kept;
  const memo = new Map();
  const memoGet = (k) => { const v = memo.get(k); memo.delete(k); memo.set(k, v); return v; };
  const memoSet = (k, v) => { memo.delete(k); memo.set(k, v); while (memo.size > PURE_MAX) memo.delete(memo.keys().next().value); };
  let keptMisses = 0;   // kanban #3556
  // EACH KEPT THREAD'S RUNS ARE ITS OWN (kanban #4195, audit #4138 q91-longrun-play-1, gap in #2121): a fresh kept thread's core-driver counts
  // run ids from 1 again, so a run opened before the restart (its RunInProgress keeps its number) stepped, pictured and dropped another entry's
  // run opened after it. The id handed out carries the kept thread's generation; an ask naming another generation's run never reaches the
  // thread ("that run went with its thread", a drop of it does nothing)
  let keptGen = 0;
  const GEN = 4294967296;
  // kanban #3883: [end time, ms held] of each slow KEPT ask in the last KEPT_WINDOW_MS - a fresh kept thread's load and a heap death included
  const keptHeld = [];
  const heldNow = (now) => {
    while (keptHeld.length && keptHeld[0][0] <= now - KEPT_WINDOW_MS) keptHeld.shift();
    let slow = 0;
    for (const [, ms, free] of keptHeld) slow += Math.max(0, ms - free);
    return slow;
  };
  const end = (why) => { ended = why; kept.end(why); };
  const call = (op, input = {}, within = null) => {
    if (ended) throw new Error(ended);
    op = String(op);
    if (oneThread || KEPT.has(op)) {
      unasked = false;
      // kanban #3556: A WARM GHOST THAT KEEPS MISSING ITS DEADLINE IS REFUSED: each miss held the seat's thread its whole deadline
      if (!oneThread && keptMisses >= KEPT_MISSES_MAX)
        throw new Error(`this core's warm ghost did not stop within its deadline ${keptMisses} times on this seat: it is not asked again here`);
      // THE WARM GHOST'S THREAD THAT DIES ENDS THAT THREAD ALONE (kanban #2121, #1489 v1-refute-45-s3-1, as #2008 for a call's own
      // thread): a player's input that kills its heap while a ghost is stepped is set by the input, not by the core, and ending the
      // core made every later signed call on this seat throw "it is not run again" while seats that never drew that ghost answered.
      // The next KEPT call gets a fresh kept thread (the open runs went with the old one: the ghosts open them again). Only the
      // plugin trial (`oneThread`), which watches one thread across calls, still ends the core.
      // kanban #3883: A WARM GHOST THAT ANSWERS JUST INSIDE ITS DEADLINE IS BOUNDED TOO (KEPT_SLOW_MS above). A cut ask that
      // runs out is not a miss (the core kept its own deadline): the ghost pauses until the window frees it. Pictures nobody signs;
      // seats need not agree on them.
      const t0 = oneThread ? 0 : performance.now();
      let cut = false;
      // kanban #5377: what this ask may hold the thread without being charged (KEPT_TICK_FREE_MS above)
      const ticks = op === 'stepTo' && input && Array.isArray(input.words) ? Math.min(input.words.length, KEPT_TICKS_MAX) : 0;
      const free = Math.max(KEPT_FREE_MS, ticks * KEPT_TICK_FREE_MS);
      if (!oneThread) {
        const slow = heldNow(t0);
        if (slow >= KEPT_SLOW_MS)
          throw new Error(`this core's warm ghost held this seat's thread ${Math.round(slow)} ms past ${KEPT_FREE_MS} ms an ask in the last ${KEPT_WINDOW_MS / 1000} s: it is not asked again here for now`);
        const left = Math.floor(KEPT_SLOW_MS - slow + free);
        const own = Math.min({ callMs, stepMs, askMs, loadMs }[DEADLINE[op] || 'askMs'], Number.isFinite(within) ? within : Infinity);
        if (left < own) { within = left; cut = true; }
      }
      try {
        if (!oneThread && kept.ended()) { kept = startThread({ files, entry }, opts); keptGen++; }
        last = kept;
        if (op !== 'open' && input && typeof input.id === 'number' && Number.isSafeInteger(input.id)) {
          if (Math.floor(input.id / GEN) !== keptGen) { if (op === 'drop') return false; throw new Error('that run went with its thread: it is opened again'); }
          input = { ...input, id: input.id % GEN };
        }
        const got = reviveFor(op, kept.call(op, input, within));
        return op === 'open' && typeof got === 'number' ? keptGen * GEN + got : got;
      }
      catch (e) { if (!oneThread && !cut && /did not stop within \d+ ms/.test(String(e && e.message))) keptMisses++; throw e; }
      finally {
        if (oneThread && kept.ended()) ended = kept.ended();
        if (!oneThread) { const now = performance.now(); if (now - t0 > free) keptHeld.push([now, now - t0, free]); }
      }
    }
    const key = PURE.has(op) ? `${op}\0${plain(input)}` : null;
    if (key !== null && memo.has(key)) return reviveFor(op, memoGet(key));
    // A CALL'S OWN THREAD THAT DIES FAILS THAT CALL ALONE (kanban #2008, #1539): its heap limit, its deadline, the backstop
    // or its load. The thread is ended - what it held goes with it - but this core's `ended` and the kept thread are not
    // touched. (kanban #4215: near the heap limit a death is NOT always set by the input - V8's GC timing decides - so a call that died is
    // "no answer" at every caller: the decide's close, a replay and runTicks each sign nothing for it, never VOID; ruling #4445 item 1.)
    // A heap death is set by the input (every seat that runs it dies), so ending the core here made every later
    // round fail on the seats that had replayed it ("it is not run again") while seats on other committees answered the
    // same round: the seat's history decided its answer again, as the array budget did before #1721.
    const one = unasked && op === 'replay' ? kept : startThread({ files, entry }, opts);
    if (one === kept) unasked = false;
    last = one;
    let json;
    try { json = one.call(op, input, within); }
    finally { if (!one.ended()) one.end('answered'); }
    if (key !== null) memoSet(key, json);
    return reviveFor(op, json);
  };
  // kanban #3556 (RCE audit #3552): THE SAME CALL, ITS THREAD'S LOAD AND ANSWER WAITED FOR WITHOUT BLOCKING THIS THREAD (Atomics.waitAsync):
  // what the seat's own thread asks while it serves - decide at a head-to-head close, a run length at POST /round. A core that spins on
  // chosen moves held the seat's thread ASK_MS (2 s) per decide, every close of every seat running that game; now it costs its own thread
  // that long and nothing else. The same thread per call, deadlines and refusals as call(); the warm ghost's ops and the plugin trial's
  // (one thread they share) are asked as call() asks them.
  const callAsync = async (op, input = {}, within = null) => {
    if (ended) throw new Error(ended);
    op = String(op);
    if (oneThread || KEPT.has(op)) return call(op, input, within);
    const key = PURE.has(op) ? `${op}\0${plain(input)}` : null;
    if (key !== null && memo.has(key)) return reviveFor(op, memoGet(key));
    const one = await startThreadAsync({ files, entry }, opts);
    last = one;
    let json;
    try { json = await one.callAsync(op, input, within); }
    finally { if (!one.ended()) await one.endAsync('answered'); }
    if (key !== null) memoSet(key, json);
    return reviveFor(op, json);
  };
  // the core's meta from the thread just loaded, before it was asked anything: what a thread of its own would answer
  let meta;
  // the meta ask inside the trial's one deadline when one is given (kanban #1719)
  try { meta = reviveFor('meta', unasked ? kept.meta : kept.call('meta', {}, Number.isFinite(until) ? leftOf(askMs) : null)); } catch (e) { kept.end(e.message); throw e; }
  memo.set(`meta\0${plain({})}`, JSON.stringify(meta));
  return Object.freeze({ call, callAsync, meta, end: () => end('ended by the node'), lastEnd: () => last.lastEnd(), endedWhy: () => ended, highWaterMb: () => last.highWaterMb() });
}

/** Does this core draw a picture (a ghost)? false only when its sandbox says it does not; null when it does not load. */
export function drawsPicture(core) {
  try { return sandboxFor(core).meta.picture; } catch { return null; }
}

const cache = new Map();
/**
 * THE SANDBOX FOR A CORE AS A GAME INSTALLED IT ({ url, hash, root?, sourceHash? }), loaded once per thread and kept: the
 * one way the node reaches a core. Throws when the core cannot be sandboxed - a node that cannot run a core in the sandbox
 * does not run it.
 */
export function sandboxFor(core, options) {
  if (!core || typeof core.url !== 'string') throw new Error('that core names no file to load');
  // kanban #4453: one core named by a version below 40 and by one of 40 runs under two rules - two sandboxes
  const key = `${core.url}|${core.root || ''}|${core.sourceHash || core.hash}${core.v40 === true ? '|v40' : ''}`;
  let s = cache.get(key);
  if (!s) {
    // A REFUSED CORE STAYS REFUSED in this thread: it is not read, started and waited for again on every ask
    try { s = loadCore(coreFiles(core), { name: core.name || String(core.hash).slice(0, 16), ...options, v40: core.v40 === true }); }
    catch (e) {
      // ...BUT A LOAD THAT ONLY RAN OUT OF TIME is not cached (kanban #1586): a busy node can miss LOAD_MS once, and a refusal kept
      // for the thread's life left every later close of that game - a head-to-head decide's retry too - failing until a restart
      // kanban #2710 (#1489 r4-hosting-6): nor one whose META ASK ran out of time - a seat busy at a core's first load (at start, or the
      // first ask after an idle sweep) missed ASK_MS there and the game was refused until a restart: every round of it unsigned
      // kanban #3843 (#1489 r30-hosting-1): nor one whose COMPILE APART (#3389, core-compile-apart.js) ran out of time - that child is
      // bounded by the same loadMs (TRIAL_MS 1.5 s at registration), compileApart keeps no verdict for a timeout, and a refusal kept
      // here left that game version unhostable on the seat until a restart after one slow child spawn at a busy start
      // kanban #4215 (#1489 q91-game-hosting-2, ruling #4445 item 1): nor A HEAP DEATH AT LOAD - near the thread's heap limit V8's GC timing, not the
      // core, decides whether it dies, so one refusal kept here left that game version unhostable on this seat by a coin flip until a restart.
      // The next ask loads it again; a core that dies at every load costs its loading each ask, as a load that ran out of time does
      // kanban #4729 (audit wf20 d1-longrun-hosting-1, gap in #4301): nor A CORE PROCESS (#3732) THE MACHINE ENDED while the core loaded in
      // it - the OOM killer's SIGKILL (or a TERM/INT/HUP sent from outside), or a process that could not be reached (spawn EAGAIN). One such
      // kill left that game version unhostable on the seat until a restart. A process that crashed on its own (SIGSEGV, SIGABRT, an exit
      // code) may be the core's doing and stays refused
      if (/did not stop within \d+ ms \((loading|meta)\)|did not compile within \d+ ms in a process of its own|compile was stopped by the machine \(\w+\) in a process of its own|the core's thread died in (loading|meta) \(out of its heap\)|the core's thread died in (loading|meta) \(the core process (ended \(SIG(KILL|TERM|INT|HUP)\)|could not be reached \()|the core grew this node by \d+ MB in (loading|meta)/.test(e.message)) throw e;
      // kanban #2549 (refute of #1695): a refusal kept for the thread's life is bounded - whatever path built its text
      s = { refused: String(e && e.message).slice(0, WHY_MAX) };
    }
    cache.set(key, s);
  }
  if (s.refused) throw new Error(s.refused);
  askedAt.set(key, Date.now());
  if (!sweeper && CORE_IDLE_MS > 0) { sweeper = setInterval(() => endIdleCores(CORE_IDLE_MS), 60000); sweeper.unref(); }
  return s;
}

/**
 * A LOAD CHECK KEEPS NO THREAD (kanban #2688, #1489 r3-hosting-2): hostedPlugins and registrationFromPackage load every installed version's
 * cores at start to check they load - and each kept a live core thread for CORE_IDLE_MS with what its top level allocated, one per version its
 * developer ever published (autoUpdate takes them unattended): a few dozen versions were GBs at every start. Answers what sandboxFor answers
 * (it throws as sandboxFor does) and ends the thread at once when this check started it; a core already running for a round is left running.
 * The next real ask loads it again (as after the idle sweep).
 */
export function sandboxChecked(core, options) {
  const key = `${core && core.url}|${(core && core.root) || ''}|${core && (core.sourceHash || core.hash)}${core && core.v40 === true ? '|v40' : ''}`;
  const had = cache.has(key);
  const s = sandboxFor(core, options);
  const meta = s.meta;
  if (!had && cache.get(key) === s && typeof s.end === 'function') {
    askedAt.delete(key); cache.delete(key);
    try { s.end(); } catch { /* already gone */ }
  }
  return { meta };
}

// AN IDLE CORE'S THREAD IS ENDED, and loaded again on its next ask (kanban #576, measured 2026-10-23 03:5xZ on test host seat 1:
// RSS 1,139 MB of which the node's own heap was 212 MB - the rest mostly the 11 worker threads, one isolate per core of every
// game version it hosts, each kept for the life of the process though most versions are seldom played). Every caller asks
// sandboxFor() for each use, so nothing holds an ended core.
const CORE_IDLE_MS = Number(process.env.ARENA_CORE_IDLE_MS || 15 * 60000);
const askedAt = new Map();
let sweeper = null;
/** End every loaded core not asked for in `idleMs`; answers how many were ended. */
export function endIdleCores(idleMs = CORE_IDLE_MS) {
  const now = Date.now();
  let ended = 0;
  for (const [key, at] of [...askedAt]) {
    if (now - at < idleMs) continue;
    const s = cache.get(key);
    askedAt.delete(key); cache.delete(key);
    if (s && typeof s.end === 'function') { try { s.end(); ended += 1; } catch { /* already gone */ } }
  }
  return ended;
}
