// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLOCK THAT SKIPS THE WAITING (kanban #7772). `fastClock()` puts its own setTimeout, setInterval, AbortSignal.timeout, Date and performance.now in the place of the
// process's. Time stands still while anything is being worked on, and goes straight to the next timer once the event loop has had nothing to do: what comes first and
// what comes late stays as it was, and a slow machine changes neither. Only for a test whose every party (seats, fronts, client, page code) runs in this one process:
// an answer from another process would find its deadline already over.
import { after, beforeEach, afterEach } from 'node:test';

const IDLE_MS = 2;   // real time the loop has to sit in its wait, with nothing arriving, before the clock moves

/** `stepMs`: every timer due within so many ms of the next one runs in the same step. Seven seats keep hundreds of timers of a few ms apart, and each step costs an idle wait.
 *  `stuckMs`: real time without a timer run or a test begun or ended, after which the file ends red and says why, instead of standing until the run's limit. */
export function fastClock({ stepMs = 0, stuckMs = 30_000 } = {}) {
  const real = { setTimeout, clearTimeout, setInterval, clearInterval, Date, timeout: AbortSignal.timeout }, perf = performance, perfNow = perf.now, epoch = Date.now();
  const timers = new Map(); let ms = 0, ids = 0, jobs = 0, stopped = false;
  let seenAt = perfNow.call(perf), stoodMs = 0, looks = 0, idleLooks = 0, running = '';
  const moved = () => { stoodMs = looks = idleLooks = 0; };
  /** Asked at every look, and whenever the clock is read: a loop that never lets the event loop turn gets no look. A machine that slept, or one long computation, counts as 1 s. */
  const stands = () => { const at = perfNow.call(perf); stoodMs += Math.min(at - seenAt, 1000); seenAt = at; if (stoodMs > stuckMs && !stopped) stuck(); };
  class Timer {
    constructor(f, wait, args, every) { Object.assign(this, { id: ++ids, f, wait: Math.max(1, Number(wait) || 0), args, every, held: true }); this.refresh(); }
    refresh() { this.at = ms + this.wait; timers.delete(this.id); timers.set(this.id, this); return this; }   // behind the others of the same ms
    ref() { this.held = true; return this; }
    unref() { this.held = false; return this; }
    hasRef() { return this.held; }
    close() { timers.delete(this.id); return this; }
    [Symbol.toPrimitive]() { return this.id; }
  }
  const clear = (undo) => (t) => { if (t instanceof Timer) t.close(); else if (!timers.delete(Number(t))) undo(t); };
  class FastDate extends real.Date {
    constructor(...a) { super(...(a.length ? a : [FastDate.now()])); }
    static now() { stands(); return epoch + Math.floor(ms); }
  }
  // work on another thread leaves the loop idle: a key being imported or a signature being made holds the clock
  const subtle = Object.getPrototypeOf(crypto.subtle), own = {};
  for (const k of ['decrypt', 'deriveBits', 'deriveKey', 'digest', 'encrypt', 'exportKey', 'generateKey', 'importKey', 'sign', 'verify']) {
    own[k] = subtle[k];
    subtle[k] = function (...a) { jobs++; const p = own[k].apply(this, a), end = () => { jobs--; }; p.then(end, end); return p; };
  }
  globalThis.setTimeout = (f, wait, ...a) => new Timer(f, wait, a, false);
  globalThis.setInterval = (f, wait, ...a) => new Timer(f, wait, a, true);
  globalThis.clearTimeout = clear(real.clearTimeout); globalThis.clearInterval = clear(real.clearInterval);
  globalThis.Date = FastDate; perf.now = () => { stands(); return ms; };
  AbortSignal.timeout = (wait) => { const c = new AbortController(); new Timer(() => c.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), wait, [], false); return c.signal; };

  const look = () => {
    const from = perf.eventLoopUtilization();
    real.setTimeout(() => {
      if (stopped) return;
      const seen = perf.eventLoopUtilization(from);
      looks++;
      if (seen.idle > IDLE_MS / 2 && seen.utilization < 0.2) { idleLooks++; if (!jobs) next(); }
      stands();
      look();
    }, IDLE_MS);
  };
  const stuck = () => {
    const why = jobs ? `${jobs} crypto job(s) still open` : !looks ? 'work that reads the clock again and again never lets the event loop turn' : !idleLooks ? `the event loop was never idle in ${looks} looks` : !timers.size ? 'no timer is left, and what the test waits for does not come' : `${timers.size} timer(s) wait, the loop was idle in only ${idleLooks} of ${looks} looks`;
    console.error(`fast-clock: the clock has stood still for ${stuckMs / 1000} s of real time in "${running}": ${why}`);
    process.exit(1);
  };
  const next = () => {
    const first = Math.min(...[...timers.values()].map((t) => t.at)), due = [...timers.values()].filter((t) => t.at <= first + stepMs).sort((a, b) => a.at - b.at);
    for (const t of due) {
      if (timers.get(t.id) !== t || t.at > first + stepMs) continue;   // cleared or set anew by one before it
      ms = Math.max(ms, t.at);
      if (t.every) t.refresh(); else timers.delete(t.id);
      moved();
      t.f(...t.args);
    }
  };
  look();
  beforeEach((t) => { running = t.name; moved(); }); afterEach(moved);
  after(() => {
    stopped = true;
    Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval, Date: real.Date });
    perf.now = perfNow; AbortSignal.timeout = real.timeout; Object.assign(subtle, own);
  });
}
