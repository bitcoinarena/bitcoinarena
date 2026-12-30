// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CORE IS READ, PREPARED AND COMPILED IN A PROCESS OF ITS OWN FIRST (kanban #3389, #7809, #6788).
//
// READ AND PREPARED: instrumentCore (core-depth.js) ran on the seat's own thread, before any time limit was looked at, and a source inside
// every size limit can take it many seconds. The seat now hands the source over unread, waits at most `ms`, and passes the text it
// gets back on to the core's own process.
//
// COMPILED: a heap overrun while V8 compiles ends that process, not the seat.
//
// V8 cannot stop partway through generating bytecode: a heap overrun inside CompileModule goes to FatalProcessOutOfMemory and node's
// handler calls abort() on the WHOLE process - the core thread's resourceLimits end JavaScript, not a compile (#3067, #3386; ending the
// worker after the compile has begun does not help). core-depth.js bounds the input (bytes, functions) as the cheap first check, but
// those bounds are measured guesses. Here every file loadCore is about to hand a core thread - prepared, exactly the text the thread
// compiles - is compiled first in a child node process whose old generation is SMALLER than the core thread's (APART_MARGIN): a core
// whose compile fits the child fits the thread, and one that does not kills only the child, and is refused by name.
//
// The child gets source text on stdin and nothing else (no env, no argument from the core); it compiles, never links or evaluates.
// An answer is kept per (source, budget, rules, heap), so a core is prepared once per thread that loads it, not at each load. A child that
// cannot be started at all is the machine's fault: this load fails for time and is asked again. It is never prepared on the seat's thread instead
// (the core's own process, #3557, could not start there either).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runnerCommand, stepDown } from './core-supervisor.js';
import { CORE_INSTRUMENTED_MAX, sourceRefusal } from './core-depth.js';

// kanban #4871 (prepub K-15): THE COMPILE CHILD IS CONFINED AS THE CORE PROCESS IS (core-supervisor.js runnerCommand). It ran as a plain node
// process of the seat's user, with the seat's files and the network open, while it parsed a stranger's core. Now it starts in bubblewrap where
// the machine has it, else under node's permission model (it reads only this node's src directory, writes nothing, starts nothing); 'plain'
// only when the owner sets ARENA_CORE_PROCESS=plain. A bwrap that cannot start steps down to the permission model once (said in the log).
const realOr = (p) => { try { return realpathSync(p); } catch { return p; } };
const CHILD = realOr(fileURLToPath(new URL('./core-compile-child.js', import.meta.url)));
const asked = () => String(process.env.ARENA_CORE_PROCESS || 'auto');
let compileMode = null;   // the mode the compile child starts in after a step down; null: as asked
/** kanban #4871: the command the compile child starts with, [command, args, mode]. */
export function compileCommand(mb, mode = compileMode || asked()) {
  return runnerCommand(mode, { script: CHILD, flags: [`--max-old-space-size=${mb}`, '--experimental-vm-modules', '--no-warnings'] });
}
/** The child's old generation is this many MB below the core thread's (a quarter of it, at most 16): the thread also holds its
 *  lockdown and the driver, the child only the compile. */
export const apartMb = (threadMb) => Math.max(4, Math.round(threadMb - Math.min(16, threadMb / 4)));
// JSON writes one character as at most six bytes
const ANSWER_BYTES_MAX = 6 * CORE_INSTRUMENTED_MAX + (1 << 16);
/** WHAT ONE THREAD KEEPS OF THE PREPARED TEXTS, in bytes of its heap. The 62 listed versions need 5.6 MB together (15 different cores and rules, the
 *  largest 0.55 MB), so this is about three times that; and it is what one core at CORE_INSTRUMENTED_MAX needs, so every core is kept once. */
const KEPT_MAX = 256, KEPT_BYTES_MAX = 2 * CORE_INSTRUMENTED_MAX;
// V8 keeps a text with one character past U+00FF at two bytes for every character
const heapBytes = (text) => (/[^\x00-\xff]/.test(text) ? 2 : 1) * text.length;
const kept = new Map();   // key -> { answer, bytes }, the last asked last
let keptBytes = 0;
function keep(key, answer) {
  const bytes = answer.files ? [...answer.files.values()].reduce((n, text) => n + heapBytes(text), 0) : 0;
  kept.set(key, { answer, bytes });
  keptBytes += bytes;
  for (const [k, old] of kept) {
    if (kept.size <= KEPT_MAX && keptBytes <= KEPT_BYTES_MAX) break;
    kept.delete(k);
    keptBytes -= old.bytes;
  }
  return answer;
}

/** `files` (Map rel -> source) prepared (instrumentCore with `budget` and `v40`) and compiled in a child with the heap `heap` names (HEAP_LIMITS'
 *  shape) less APART margin, within `ms`. Answers { ok: true, files: Map rel -> prepared text } or { ok: false, why, outOfTime? }. */
export function prepareApart(files, { heap, ms, budget, v40 = false }) {
  const mb = apartMb(Number(heap && heap.maxOldGenerationSizeMb) || 128);
  const tooLong = sourceRefusal(files.values(), budget);
  if (tooLong) return { ok: false, why: tooLong };
  const h = createHash('sha256').update(JSON.stringify([mb, v40, budget, [...files].map(([rel, text]) => [rel, text.length])]));
  for (const text of files.values()) h.update(text);
  const key = h.digest('hex');
  const had = kept.get(key);
  if (had) { kept.delete(key); kept.set(key, had); return had.answer; }
  const input = JSON.stringify({ files: [...files], budget, v40 });
  const run = () => {
    let cmd;
    try { cmd = compileCommand(mb); } catch (e) { return { error: { code: e.message }, status: null, signal: null, stdout: '', stderr: '' }; }
    const got = spawnSync(cmd[0], cmd[1], { input, env: {}, encoding: 'utf8', timeout: Math.max(1, ms), maxBuffer: ANSWER_BYTES_MAX, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    got.mode = cmd[2];
    return got;
  };
  let r = run();
  // kanban #4871: bubblewrap's own refusal (no user namespaces here) is the machine's, not the core's - once, the permission model alone
  if (r.mode === 'bwrap' && !compileMode && !r.stdout && /^bwrap:/m.test(String(r.stderr || '')) && stepDown(asked(), 'bwrap')) {
    compileMode = stepDown(asked(), 'bwrap');
    console.log(`[sandbox] bwrap could not start the compile child (${String(r.stderr).trim().slice(0, 120)}): it runs under node's permission model alone (kanban #4871)`);
    r = run();
  }
  if (r.error && r.error.code === 'ETIMEDOUT') return { ok: false, outOfTime: true, why: `the core did not compile within ${ms} ms in a process of its own` };
  if (/heap out of memory|Reached heap limit|out of memory: Zone/i.test(String(r.stderr || '')))
    return keep(key, { ok: false, why: `the core runs out of heap while it compiles (${mb} MB, in a process of its own: ${r.signal || `exit ${r.status}`})` });
  const said = r.status === 0 ? answerOf(r.stdout, files) : null;
  if (said) return keep(key, said);
  // A CHILD THE MACHINE KILLED IS NOT THE CORE'S FAULT (kanban #4301): one that did not start, or ended without an answer and without V8's word
  // that the heap ran out, is refused this time, not kept, and asked again. Under bubblewrap a kill inside is an exit code of 128 + the signal
  const how = r.signal || (r.error && r.error.code) || `exit ${r.status}`;
  return { ok: false, outOfTime: true, why: `the core's compile was stopped by the machine (${String(how).replace(/\W+/g, '_').slice(0, 60)}) in a process of its own` };
}

/** What the child said (core-compile-child.js), or null when that is no whole answer. Read by its place, the first line: the text in it is the core's and
 *  may hold any word this child says. A compile error of the core's own is not judged here: the core thread names it. */
function answerOf(stdout, files) {
  let said;
  try { said = JSON.parse(String(stdout).split('\n', 1)[0]); } catch { return null; }
  if (typeof said.refused === 'string') return { ok: false, why: said.refused };
  if (!Array.isArray(said.prepared) || said.prepared.length !== files.size) return null;
  return { ok: true, files: new Map([...files.keys()].map((rel, i) => [rel, String(said.prepared[i])])) };
}
