// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A MARKET'S CODE, RUN ONLY HERE (kanban #920, docs/MARKET-CREATOR.md; spec §0A.6's sandbox for one pure function). A process of its own with a
// 128 MB heap, a fresh vm context with code generation off, and the clock, randomness and everything else a node could differ on taken away. Only strings
// cross: what was read goes in as JSON text and the answer comes out as JSON text, so no object of the node's is ever in reach. The process is ended at the limit.
// kanban #4783: A PROCESS, NOT A WORKER THREAD OF THE SEAT'S. A decide() whose answer is a few million small rows ran the worker out of its heap inside V8's
// JSON builtin, where V8 cannot end only the thread: the whole seat aborted (SIGABRT, the #3067 lesson; cores left the seat's process for it in #3557/#3732).
// Now a heap overrun kills only this child. And the answer is bounded in the context before it leaves (MARKET_ANSWER_MAX; an outcome is a few hundred
// bytes), the child never parses it, and the seat reads at most that much of the child's output before it parses.
// kanban #4864 (prepub K-07): THE HEAP LIMIT BOUNDS ONLY THE HEAP. ArrayBuffer and the typed arrays allocate outside it (the audit's PoC held 1.5 GB
// resident), so the context has none of them: no ArrayBuffer, DataView or typed array (a pure decide() over JSON needs none). And where the machine
// shows it (/proc), the seat watches the child's resident size and ends it past MARKET_RSS_MAX_MB, whatever else would allocate off the heap.
import { spawn } from 'node:child_process';
import { readFileSync, writeSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const MARKET_RUN_MS = 2000;
/** kanban #4783: the most characters of a market code's JSON answer. */
export const MARKET_ANSWER_MAX = 64 * 1024;
/** kanban #4864: the child ends past this resident size (node itself, its 128 MB heap, the young generation, and room). */
export const MARKET_RSS_MAX_MB = 400;
const REMOVED = ['Date', 'Intl', 'WebAssembly', 'SharedArrayBuffer', 'Atomics', 'eval', 'Function', 'WeakRef', 'FinalizationRegistry', 'console',
  // kanban #4864: everything that allocates memory outside the heap limit
  'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float16Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array'];
// kanban #4799: THE SEAT'S LOCALE, as core-host.js does for cores since #1623. Intl is gone, but toLocaleString, localeCompare and the
// toLocale*Case methods still answer by the process's ICU default locale - the seat's LANG/LC_ALL, or on some systems the machine's own
// setting, which the child's empty env does not take away - so one decide() on one reading attested YES on one seat and NO on another.
// Each is replaced by its locale-free twin (toLocaleString is toString; Array's calls the elements' own, so it follows; localeCompare
// compares code units), fixed and not configurable, before the code runs. The same answer on every seat, whatever its locale.
const LOCK_LOCALE = `"use strict"; (() => {
  const apply = Reflect.apply, lock = (o, m, f) => Object.defineProperty(o, m, { value: f, writable: false, configurable: false, enumerable: false });
  const nToS = Number.prototype.toString, bToS = BigInt.prototype.toString, up = String.prototype.toUpperCase, low = String.prototype.toLowerCase;
  const strOf = (s) => { if (s === null || s === undefined) throw new TypeError('String.prototype method called on null or undefined'); return String(s); };
  lock(Number.prototype, 'toLocaleString', { toLocaleString() { return apply(nToS, this, []); } }.toLocaleString);
  lock(BigInt.prototype, 'toLocaleString', { toLocaleString() { return apply(bToS, this, []); } }.toLocaleString);
  lock(String.prototype, 'toLocaleUpperCase', { toLocaleUpperCase() { return apply(up, strOf(this), []); } }.toLocaleUpperCase);
  lock(String.prototype, 'toLocaleLowerCase', { toLocaleLowerCase() { return apply(low, strOf(this), []); } }.toLocaleLowerCase);
  lock(String.prototype, 'localeCompare', { localeCompare(that) { const a = strOf(this), b = String(that); return a < b ? -1 : a > b ? 1 : 0; } }.localeCompare);
})();`;
// kanban #4864: the child's resident size in MB, where /proc shows it (Linux); null elsewhere
const rssMb = (pid) => { try { const m = /VmRSS:\s*(\d+)\s*kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8')); return m ? Number(m[1]) / 1024 : null; } catch { return null; } };
const SELF = fileURLToPath(import.meta.url);
const CHILD_FLAG = '--arena-market-run';
// how long the child may take to start before its own limit runs (a loaded machine starts node slowly; that is not the code's time)
const START_MS = 15000;
// what the seat reads of the child: the one-line head and the answer, in UTF-8 (at most 3 bytes a character)
const OUT_MAX = 3 * MARKET_ANSWER_MAX + 1024;

/** Runs `decide(reads, market)`. Answers { ok: true, out } or { ok: false, why }. */
export function runMarketCode({ code, reads, market }, { limitMs = MARKET_RUN_MS } = {}) {
  return new Promise((done) => {
    let p;
    try {
      p = spawn(process.execPath, ['--max-old-space-size=128', '--max-semi-space-size=8', SELF, CHILD_FLAG],
        { env: {}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { done({ ok: false, why: `the sandbox did not start: ${String(e.message).slice(0, 200)}` }); return; }
    let over = false; let out = Buffer.alloc(0); let said = ''; let t = null; let w = null;
    const end = (r) => { if (over) return; over = true; clearTimeout(t); clearTimeout(s); clearInterval(w); try { p.kill('SIGKILL'); } catch { /* gone */ } done(r); };
    const s = setTimeout(() => end({ ok: false, why: 'The sandbox did not start in time' }), START_MS);
    // kanban #4864: the RSS watch (stops itself where /proc is not there)
    w = setInterval(() => { const mb = rssMb(p.pid); if (mb === null) clearInterval(w); else if (mb > MARKET_RSS_MAX_MB) end({ ok: false, why: 'Out of memory' }); }, 25);
    const go = () => { if (t || over) return; clearTimeout(s); t = setTimeout(() => end({ ok: false, why: `Stopped after ${limitMs / 1000} s` }), limitMs); };
    p.stdout.on('data', (c) => {
      if (over) return;
      out = Buffer.concat([out, c]);
      if (out.length > OUT_MAX) { end({ ok: false, why: 'The answer is too large' }); return; }
      if (out[0] === 0x67 /* g: the child starts the code now */) go();
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (x) => { if (said.length < 2048) said += x; });
    p.stdin.on('error', () => { /* the child is gone; its exit says why */ });
    p.on('error', (e) => end({ ok: false, why: `the sandbox did not start: ${String(e.message).slice(0, 200)}` }));
    p.on('close', (status, signal) => {
      if (over) return;
      const text = out.toString('utf8');
      const nl = text.indexOf('\n', 2);
      const head = nl < 0 ? '' : text.slice(2, nl); const body = nl < 0 ? '' : text.slice(nl + 1);
      if (text.startsWith('g\n') && head === 'ok' && status === 0) {
        try { end({ ok: true, out: JSON.parse(body) }); } catch { end({ ok: false, why: 'The answer is not JSON' }); }
        return;
      }
      if (text.startsWith('g\n') && head === 'no' && status === 0) { end({ ok: false, why: body.slice(0, 300) }); return; }
      end({ ok: false, why: /heap limit|out of memory/i.test(said) || signal === 'SIGABRT' || status === 134 ? 'Out of memory' : 'The code ended without an answer' });
    });
    p.stdin.end(JSON.stringify({ code: String(code), reads: JSON.stringify(reads ?? null), market: JSON.stringify(market ?? null) }));
  });
}

async function child() {
  const say = (s) => { const b = Buffer.from(s, 'utf8'); let at = 0; while (at < b.length) at += writeSync(1, b, at); };
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) input += c;
  const { code, reads, market } = JSON.parse(input);
  say('g\n');
  try {
    const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
    vm.runInContext(`"use strict"; for (const k of ${JSON.stringify(REMOVED)}) delete globalThis[k]; delete Math.random;`, ctx);
    vm.runInContext(LOCK_LOCALE, ctx);
    vm.runInContext(`"use strict";\n${code}`, ctx);
    // kanban #4783: the answer's text is measured in the context; a text over the bound never leaves it, and nothing parses it here
    const text = vm.runInContext(`(function (t) { return typeof t === 'string' && t.length > ${MARKET_ANSWER_MAX} ? null : t; })(JSON.stringify(decide(JSON.parse(${JSON.stringify(reads)}), JSON.parse(${JSON.stringify(market)}))))`, ctx);
    if (text === null) say('no\nThe answer is too large');
    else if (typeof text === 'string') say(`ok\n${text}`);
    else say('no\ndecide returned nothing');
  } catch (e) { say(`no\n${String((e && e.message) || e).slice(0, 300)}`); }
  process.exit(0);
}

if (process.argv[1] === SELF && process.argv[2] === CHILD_FLAG) child();
