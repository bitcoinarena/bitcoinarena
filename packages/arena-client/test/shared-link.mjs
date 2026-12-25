// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SEATS BEHIND ONE PLAYER'S LINK, ON A CLOCK THE TEST DRIVES: every answer under way shares the link's rate, and no real time passes.
import { mock } from 'node:test';

const STEP_MS = 10;

/**
 * `seats`: host -> { status, body, silent, slow (bytes/s this seat gives at most), after (ms until it begins, else `latency`), cutAt (the answer
 * breaks off after so many bytes) }.
 * Answers { fetcher, asked, stats, run(promise, limitMs) -> { ms, value } }. Timers must be mocked by the caller.
 */
export function sharedLink(seats, { rate, latency }) {
  const stats = { sent: 0, aborted: 0 }, asked = [], live = new Set();
  let now = 0;
  const wire = (body, seat, signal) => new ReadableStream({ start(c) {
    const s = { c, body, at: 0, seat };
    live.add(s);
    signal?.addEventListener('abort', () => { if (live.delete(s)) { stats.aborted++; c.error(signal.reason); } });
  } });
  const fetcher = (url, { signal } = {}) => new Promise((resolve, reject) => {
    const host = new URL(url).host, seat = seats[host];
    asked.push({ host, at: now });
    if (signal?.aborted) return reject(signal.reason);
    signal?.addEventListener('abort', () => reject(signal.reason));
    if (seat.silent) return;
    setTimeout(() => resolve(new Response(wire(seat.body, seat, signal), { status: seat.status || 200 })), seat.after ?? latency);
  });
  const step = () => {
    let left = rate * STEP_MS / 1000;
    const open = [...live].map((s) => ({ s, may: Math.min((s.seat.slow || Infinity) * STEP_MS / 1000, s.body.length - s.at) })).sort((a, b) => a.may - b.may);
    open.forEach(({ s, may }, i) => {
      const n = Math.min(Math.max(1, Math.floor(Math.min(may, left / (open.length - i)))), s.body.length - s.at);
      left -= n; stats.sent += n;
      s.c.enqueue(s.body.subarray(s.at, s.at + n)); s.at += n;
      if (s.seat.cutAt && s.at >= s.seat.cutAt) { live.delete(s); s.c.error(new Error('the connection broke off')); }
      else if (s.at >= s.body.length) { live.delete(s); s.c.close(); }
    });
  };
  const run = async (promise, limitMs = 60000) => {
    let done = null;
    const from = now;
    Promise.resolve(promise).then((value) => { done = { value }; }, (error) => { done = { error }; });
    for (;;) {
      await new Promise((r) => setImmediate(r));
      if (done) { if (done.error) throw done.error; return { ms: now - from, value: done.value }; }
      if (now - from >= limitMs) throw new Error(`not done after ${limitMs} ms`);
      now += STEP_MS; step(); mock.timers.tick(STEP_MS);
    }
  };
  return { fetcher, asked, stats, run };
}

/** Runs `f` with setTimeout and setInterval driven by hand. */
export async function withClock(f) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  try { return await f(); } finally { mock.timers.reset(); }
}
