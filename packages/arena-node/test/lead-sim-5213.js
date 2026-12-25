// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import { skipTo, testNow } from './test-clock.js';

// While a simulation runs, the process's setTimeout and clearTimeout are its own (any build of order-batch.js runs on it unchanged).
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let running = null;

class Timer {
  constructor(sim, at, fn, args) { Object.assign(this, { sim, at, fn, args, seq: ++sim.seq, live: true }); }
  ref() { return this; }
  unref() { return this; }
  hasRef() { return true; }
  [Symbol.toPrimitive]() { return this.seq; }
}

globalThis.setTimeout = function setTimeout(fn, ms, ...args) {
  if (!running) return real.setTimeout(fn, ms, ...args);
  const d = Number(ms);
  const t = new Timer(running, running.t + (d >= 1 && d <= 2147483647 ? d : 1), fn, args);
  running.timers.push(t);
  return t;
};
globalThis.clearTimeout = function clearTimeout(h) {
  if (!(h instanceof Timer)) { real.clearTimeout(h); return; }
  h.live = false;
  if (h.real) real.clearTimeout(h.real);
};

const turn = () => new Promise((r) => setImmediate(r));
const IDLE_TURNS = 12;

export class Simulation {
  constructor(startMs) { this.t = startMs; this.cpuFree = startMs; this.timers = []; this.seq = 0; this.now = () => this.t; }

  start() { if (running) throw new Error('a simulation is running already'); running = this; return this; }

  async settle() { for (let i = 0; i < IDLE_TURNS; i++) await turn(); }

  fire(end) {
    this.timers = this.timers.filter((x) => x.live);
    if (!this.timers.length) return false;
    const next = this.timers.reduce((a, b) => (b.at < a.at || (b.at === a.at && b.seq < a.seq) ? b : a));
    const at = Math.max(next.at, this.cpuFree);
    if (at > end) return false;
    next.live = false;
    this.t = Math.max(this.t, at);
    next.fn(...next.args);
    return true;
  }

  busy(ms) { this.cpuFree = Math.max(this.cpuFree, this.t) + ms; }

  async until(p) {
    let done = false;
    p.then(() => { done = true; }, () => { done = true; });
    for (;;) {
      await this.settle();
      if (done) return p;
      if (!this.fire(Infinity)) throw new Error('simulation: the lead waits on nothing');
    }
  }

  async advance(ms) {
    const end = this.t + ms;
    for (;;) { await this.settle(); if (!this.fire(end)) break; }
    this.t = Math.max(this.t, end);
  }

  // every timer left fires in simulated time (up to `ms` more); what is still due after that goes back to the real clock
  async stop(ms = 30000) {
    try {
      await this.advance(ms);
    } finally {
      running = null;
      for (const x of this.timers.filter((y) => y.live)) x.real = real.setTimeout(x.fn, Math.max(1, x.at - this.t), ...x.args);
      this.timers = [];
    }
  }
}

export const CALIBRATED = { latencyMs: 2, serviceMs: { '/batch-proposal': 3, '/batch': 4, '/batch-void-ask': 2, '/batch-certificate': 1, '/batch-void': 1, '/book-certificates': 2 } };

const json = (status, body) => new Response(JSON.stringify(body, (key, v) => (typeof v === 'bigint' ? String(v) : v)), { status, headers: { 'content-type': 'application/json' } });

async function door(d, url, opts) {
  const rid = new Uint8Array(Buffer.from(url.searchParams.get('round') || '', 'hex'));
  const ob = d.orderBook, k = url.searchParams.get('k');
  if (url.pathname === '/batch-proposal') return json(200, ob.proposal(rid, Number(k)));
  if (url.pathname === '/batch-reports') return json(200, { reports: ob.reportsOf(rid, Number(k)) });
  if (url.pathname === '/book-certificates') {
    const after = url.searchParams.get('after'), from = after === null ? null : Number(after);
    const page = url.searchParams.get('page') === '1' ? ob.certificatesPage(rid, from) : null;
    return json(200, { certificates: page ? page.certificates : ob.certificates(rid, from), ...(page ? { more: page.more } : {}),
      pending: ob.pending(rid).filter((x) => from === null || x > from).map(String) });
  }
  const body = opts && opts.body ? JSON.parse(opts.body) : {};
  const got = url.pathname === '/batch' ? await ob.acceptSynced(rid, body)
    : url.pathname === '/batch-certificate' ? ob.certify(rid, body)
      : url.pathname === '/batch-void' ? ob.applyVoid(rid, body)
        : url.pathname === '/batch-void-ask' ? await ob.voidAsk(rid, Number(k), body)
          : null;
  if (!got) throw new Error(`simulation: no door for ${url.pathname}`);
  if (!got.ok) return new Response(String(got.why), { status: got.status || 409 });
  return json(got.fresh === false ? 200 : 201, got);
}

/**
 * The seats' requests to each other on `sim`. Each takes `latencyMs` each way; the seat it reaches holds the CPU for `serviceMs[path]`.
 * `delay(from, to, url, opts)` (ms) holds a request before it leaves; `down(from, to, url)` (ms) fails it after that long without reaching the
 * seat. `restore()` gives every seat its own fetcher and clock back.
 */
export function network(sim, nodes, { latencyMs = 1, serviceMs = {}, delay = () => 0, down = () => 0 } = {}) {
  const saved = nodes.map((d) => [d, d.orderBook.fetcher, d.orderBook.now]);
  const byPort = new Map(nodes.map((d) => [String(d.port), d]));
  const route = (from, u, opts = {}) => new Promise((resolve, reject) => {
    const url = new URL(String(u)), to = byPort.get(url.port);
    if (!to) { reject(new Error(`simulation: no seat at ${url.host}`)); return; }
    const signal = opts.signal;
    let timer = null;
    const gone = () => { clearTimeout(timer); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); };
    if (signal) { if (signal.aborted) { gone(); return; } signal.addEventListener('abort', gone, { once: true }); }
    const done = (f) => { if (signal) signal.removeEventListener('abort', gone); f(); };
    const fail = down(from, to, url);
    if (fail) { timer = setTimeout(() => done(() => reject(new Error('unreachable (simulation)'))), fail); return; }
    timer = setTimeout(async () => {
      sim.busy(serviceMs[url.pathname] || 0);
      let res;
      try { res = await door(to, url, opts); } catch (e) { res = new Response(String(e.message), { status: 500 }); }
      timer = setTimeout(() => done(() => resolve(res)), Math.max(0, sim.cpuFree - sim.t) + latencyMs);
    }, (delay(from, to, url, opts) || 0) + latencyMs);
  });
  for (const d of nodes) { d.orderBook.fetcher = (u, o) => route(d, u, o); d.orderBook.now = sim.now; }
  return { restore: () => { for (const [d, f, n] of saved) { d.orderBook.fetcher = f; d.orderBook.now = n; } } };
}

export async function simulateLeads(fixture, run) {
  const { w, B, k } = fixture;
  const sim = new Simulation(testNow()).start();
  const net = network(sim, w.nodes, CALIBRATED);
  const at = async (ms) => {
    const delay = ms - sim.now();
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  };
  try {
    await sim.until(run({
      ...fixture, at, now: sim.now,
      untilCutoff: (batch) => at((batch + 1) * B + 20),
      since: () => sim.now() - (k + 1) * B,
    }));
  } finally {
    try {
      await sim.stop();
    } finally {
      net.restore();
      skipTo(sim.now() + 1);
    }
  }
}
