// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6126: seven modelled seats on a virtual clock, a whole run in a fraction of a second. (Written by a critic of the change.)
// A player's real Client against seven seats, on a virtual clock. The seats follow round.js batch()/checkpoint() in the same order of checks.
import { decodeCheckpoint, checkpointId, splitSigned, NO_PREVIOUS, provesEquivocation } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { splitSignedBatch, batchId } from '../../arena-protocol/src/batch.js';
const G0 = new Uint8Array(32);
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { encodeEntryContract, entryId as eidOf } from '../../arena-protocol/src/contracts.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';

const realImmediate = globalThis.setImmediate;
export class Clock {
  constructor() { this.t = 1_800_000_000_000; this.q = []; this.n = 0; this.skew = 0; }   // `skew`: how far the device's clock is wrong; the time gone by is not
  at(ms, fn) { const e = { t: this.t + Math.ceil(Math.max(0, Number(ms) || 0)), n: this.n++, fn, unref() { return this; }, ref() { return this; } }; this.q.push(e); return e; }
  install() {
    const c = this;
    globalThis.setTimeout = (fn, ms, ...a) => c.at(ms, () => fn(...a));
    globalThis.clearTimeout = (e) => { if (e) e.dead = true; };
    globalThis.setInterval = (fn, ms) => { const h = { unref() { return h; } }; const go = () => { if (h.dead) return; fn(); if (!h.dead) c.at(ms, go); }; c.at(ms, go); return h; };
    globalThis.clearInterval = (h) => { if (h) h.dead = true; };
    Date.now = () => c.t + c.skew;
    Object.defineProperty(globalThis, 'performance', { value: { now: () => c.t }, configurable: true, writable: true });
    AbortSignal.timeout = (ms) => { const ac = new AbortController(); c.at(ms, () => ac.abort(new Error('timeout'))); return ac.signal; };
  }
  async settle() { for (let i = 0; i < 2; i++) await new Promise((r) => realImmediate(r)); }
  async run(until) {
    await this.settle();
    for (;;) {
      let b = -1;
      for (let i = 0; i < this.q.length; i++) { const e = this.q[i]; if (e.dead) continue; if (b < 0 || e.t < this.q[b].t || (e.t === this.q[b].t && e.n < this.q[b].n)) b = i; }
      if (b < 0 || this.q[b].t > until) { this.t = until; this.q = this.q.filter((e) => !e.dead); return; }
      const e = this.q.splice(b, 1)[0]; this.t = Math.max(this.t, e.t); e.fn(); await this.settle();
      if (this.q.length > 400) this.q = this.q.filter((x) => !x.dead);
    }
  }
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const cat = (l) => { const o = new Uint8Array(l.reduce((n, x) => n + x.length, 0)); let a = 0; for (const x of l) { o.set(x, a); a += x.length; } return o; };
export const signId = (id) => { const h = sha256(cat([new TextEncoder().encode('sess'), id])); return cat([h, h]); };
export const verifySess = async (sig, id) => same(sig, signId(id));

export class World {
  constructor(clock, { lat = [10, 25, 40, 60, 80, 120, 150], blockTicks = 10800, transcriptAfter = 0 } = {}) {
    this.transcriptAfter = transcriptAfter;   // a seat reads and answers GET /transcript only so many ms after it was asked (kanban #6126)
    this.clock = clock; this.blockTicks = blockTicks; this.start = clock.t;
    this.roundId = sha256(new Uint8Array([1])); const z = new Uint8Array(32);
    this.entry = { roundId: this.roundId, playerPubkey: sha256(new Uint8Array([2])), sessionPubkey: sha256(new Uint8Array([3])), stakeCommitment: z, stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
      joinTick: 0, worldSecret: z, vssSharesRef: z, stakePoint: new Uint8Array(33), feePreimage: z, stakeLockOutpoint: { txid: z, outIdx: 0n }, feeLockOutpoint: { txid: z, outIdx: 0n }, claimKeyAttestationRef: z };
    encodeEntryContract(this.entry); this.entryId = eidOf(this.entry);
    this.line = 'up';            // the player's own line: up | dead (every frame both ways waits, sockets stay open) | cut (sockets closed, connects fail)
    this.seats = lat.map((l, i) => ({ i, base: `http://s${i}.test`, key: sha256(new Uint8Array([9, i])), lat: l, mode: 'up', batches: [], ids: new Map(), next: 0, marks: [], refusedKids: [], lagRefused: new Set(), log: [] }));
    this.socks = new Set(); this.held = [];
    const w = this;
    globalThis.WebSocket = class { constructor(u) { return new Sock(w, u); } };
    globalThis.fetch = (u, o = {}) => w.fetch(String(u), o);
  }
  seatOf(u) { const m = /\/\/s(\d+)\.test/.exec(u); return this.seats[Number(m[1])]; }
  // a leg over the network: delivered after the latency, or once the line / the seat is there again (TCP sends again)
  leg(seat, fn, alive) {
    const go = () => { if (alive && !alive()) return; if (this.line === 'dead' || seat.mode === 'silent') { this.held.push({ seat, go }); return; } fn(); };
    this.clock.at(seat.lat, go);
  }
  heal() { const h = this.held; this.held = []; for (const x of h) this.clock.at(x.seat.lat, x.go); }
  /** The line is back and the sockets of before stay open and mute: what was on them is lost, new ones and the seats' HTTP work (kanban #6126). */
  backMute() { for (const s of this.socks) s.mute = true; this.held = []; this.setLine('up'); }
  setLine(m) { this.line = m; if (m === 'cut') for (const s of [...this.socks]) s.cut(); if (m === 'up') this.heal(); }
  // mode: up | down (its process is gone: sockets close, connects are refused) | silent (nothing comes back, sockets stay open)
  setSeat(i, m) { const s = this.seats[i]; s.mode = m; if (m === 'down') for (const k of [...this.socks]) if (k.seat === s) k.cut(); if (m === 'up') this.heal(); }
  nowTick() { const ms = this.clock.t - this.start; return ms > 0 ? Number(ticksForMs(BigInt(Math.floor(ms))).ticks) : 0; }
  batch(s, bytes) {
    const { batch: b, id } = splitSignedBatch(bytes); const h = toHex(id);
    if (s.ids.has(h)) return '0';
    const head = s.batches.length ? s.batches.at(-1).id : G0;
    if (!same(b.previousHash, head)) return 'error the batch does not follow the chain head';
    if (b.firstTick !== s.next) return `error expected tick ${s.next}, got ${b.firstTick}`;
    s.ids.set(h, s.batches.length); s.batches.push({ id, b, bytes, sig: bytes.slice(-64) }); s.next += b.ticks.length; return String(b.ticks.length);
  }
  mark(s, bytes) {
    const c = decodeCheckpoint(splitSigned(bytes).body), id = checkpointId(c), h = toHex(id);
    const receipt = () => joinSignedReceipt(encodeCheckpointReceipt({ checkpointId: id, receivedAtMs: BigInt(Math.floor(this.clock.t)), nodePubkey: s.key }), new Uint8Array(64).fill(7));
    if (same(c.previousHash, NO_PREVIOUS) && c.tick > 900) return 'error FORFEIT: the first mark is after the start deadline';
    const at = s.marks.find((m) => m.c.tick === c.tick);
    if (at) { if (toHex(at.id) === h) return receipt(); s.refusedKids.push({ c, id, bytes }); return `error equivocation at tick ${c.tick}: already stored`; }
    const head = s.marks.at(-1);
    if (!same(c.previousHash, head ? head.id : NO_PREVIOUS)) { s.refusedKids.push({ c, id, bytes }); return 'error the checkpoint does not follow the chain head'; }
    if (head && c.tick <= head.c.tick) return `error expected a tick after ${head.c.tick}, got ${c.tick}`;
    if (!same(c.inputChainHash, G0) && !s.ids.has(toHex(c.inputChainHash))) return 'error the checkpoint names inputs this node has not seen';
    if (c.tick > s.next) return `error the checkpoint is at tick ${c.tick} and this node holds this run's inputs only before tick ${s.next}: send the batches first`;
    const behind = this.nowTick() - c.tick;
    if (behind > 1500) { s.lagRefused.add(h); return `error the mark at tick ${c.tick} is ${behind} ticks behind the round's clock (more than 600 + the start deadline, 1500): not receipted here`; }
    s.marks.push({ c, id, bytes, at: this.clock.t }); return receipt();
  }
  frame(s, data) {
    if (typeof data === 'string') return data === 'nonce' ? 'error unknown text message' : data.startsWith('watch') ? 'watching 0' : 'error unknown text message';
    try { return data[0] === 0x05 ? this.mark(s, data) : this.batch(s, data); } catch (e) { return `error ${e.message}`; }
  }
  fetch(u, o) {
    const s = this.seatOf(u);
    return new Promise((ok, no) => {
      if (o.signal) o.signal.addEventListener('abort', () => no(new Error('aborted')));
      if (this.line === 'cut') { this.clock.at(5, () => no(new TypeError('Failed to fetch'))); return; }
      if (s.mode === 'down') { this.clock.at(s.lat * 2, () => no(new TypeError('Failed to fetch'))); return; }
      const answer = () => { const a = this.http(s, u, o); this.leg(s, () => ok(a)); };
      this.leg(s, () => { if (this.transcriptAfter && u.includes('/transcript')) this.clock.at(this.transcriptAfter, answer); else answer(); });
    });
  }
  http(s, u) {
    const bin = (b, status = 200) => ({ ok: status < 300, status, headers: { get: () => null }, body: null, arrayBuffer: async () => b, text: async () => new TextDecoder().decode(b), json: async () => JSON.parse(new TextDecoder().decode(b)) });
    const p = new URL(u).pathname, txt = (t, st) => bin(new TextEncoder().encode(t), st);
    if (p === '/transcript') return bin(encodeTranscript({ roundId: this.roundId, entryId: this.entryId, batches: s.batches.map((x) => x.b), marks: [] }));
    if (p === '/batch-signatures') return bin(cat(s.batches.map((x) => x.sig)));
    if (p === '/checkpoints') return bin(cat(s.marks.map((m) => m.bytes)));
    if (p === '/receipts') return bin(cat(s.marks.map((m) => joinSignedReceipt(encodeCheckpointReceipt({ checkpointId: m.id, receivedAtMs: BigInt(Math.floor(m.at)), nodePubkey: s.key }), new Uint8Array(64).fill(7)))));
    if (p === '/entry') return bin(encodeEntryContract(this.entry));
    if (p === '/lock-settlement') return txt('{"state":"NONE"}');
    return txt('no', 404);
  }
  client(Client, home = 0) {
    const c = new Client({ base: this.seats[home].base, core: null, sign: async (id) => signId(id), verify: () => true, verifySession: verifySess });
    c.nodes = this.seats.map((s) => s.key); c.gameVerifySlots = 7; c.joinedEntry = this.entry;
    c.deliverTo(this.seats.map((s) => s.base)); c.roundFor = async () => ({ blockTicks: this.blockTicks, startTimeMs: BigInt(Math.floor(this.start)) });
    c.onDrop = () => { const r = c.reconnect({ roundId: this.roundId, entryId: this.entryId }); if (r && r.catch) r.catch(() => {}); };
    return c;
  }
  // the marks the seats hold, as #forkFromPeers sets them against each other at the close
  async fork() {
    const all = new Map(); for (const s of this.seats) for (const m of s.marks) all.set(toHex(m.id), { ...m, seat: s.i });
    const l = [...all.values()];
    for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) { const p = await provesEquivocation(l[i].bytes, l[j].bytes, this.entry.sessionPubkey, verifySess); if (p.ok) return `${p.how}: tick ${l[i].c.tick} at seat ${l[i].seat}, tick ${l[j].c.tick} at seat ${l[j].seat}`; }
    return null;
  }
  batchFork() {
    const kid = new Map(); for (const s of this.seats) for (const x of s.batches) { const p = toHex(x.b.previousHash), i = toHex(x.id); if (kid.has(p) && kid.get(p) !== i) return `two batches on one head at seat ${s.i} tick ${x.b.firstTick}`; kid.set(p, i); }
    return null;
  }
  holders(tick) { return this.seats.filter((s) => s.marks.some((m) => m.c.tick === tick)).map((s) => s.i); }
}
class Sock {
  constructor(w, u) {
    this.w = w; this.seat = w.seatOf(u); this.readyState = 0; this.h = {}; this.bufferedAmount = 0; this.queue = Promise.resolve(); w.socks.add(this);
    if (w.line === 'cut' || this.seat.mode === 'down') w.clock.at(w.line === 'cut' ? 5 : this.seat.lat * 2, () => { if (this.readyState < 2) this.cut(); });
    else w.leg(this.seat, () => w.leg(this.seat, () => { if (this.readyState === 0) { this.readyState = 1; this.emit('open', {}); } }, () => this.readyState < 2), () => this.readyState < 2);
  }
  addEventListener(k, f) { (this.h[k] = this.h[k] || []).push(f); }
  emit(k, e) { for (const f of this.h[k] || []) f(e); }
  send(d) { if (this.mute) return; const data = typeof d === 'string' ? d : new Uint8Array(d); if (this.w.onFrame && this.w.onFrame(this, data) === 'lost') return;
    this.w.leg(this.seat, () => { const a = this.w.frame(this.seat, data); if (this.w.onAnswer && this.w.onAnswer(this, data, a) === 'lost') return; this.w.leg(this.seat, () => { if (this.readyState === 1) this.emit('message', { data: typeof a === 'string' ? a : a.slice().buffer }); }, () => this.readyState === 1); }, () => this.readyState === 1 || (this.w.late && this.seat.mode !== 'down')); }
  cut() { if (this.readyState === 3) return; const early = this.readyState === 0; this.readyState = 3; if (early) this.emit('error', { message: 'socket error' }); this.w.socks.delete(this); this.emit('close', {}); }
  close() { this.cut(); }
}
// the page: 6 ticks a slot, a drain each, a mark each 60 ticks, the core's word at `end`
export async function play(clock, w, c, { end, from = 0, events = [], tail = 60000, untilTick = null } = {}) {
  c.setRound && !c.where && c.setRound({ roundId: w.roundId, entryId: w.entryId, blockTicks: w.blockTicks });
  const ev = [...events].sort((a, b) => a.at - b.at); let tick = from;
  const word = (t) => { const x = new Array(5).fill(0); x[0] = t; return x; };
  const evTo = async (t) => { while (ev.length && w.start + ev[0].at <= t) { const e = ev.shift(); await clock.run(w.start + e.at); e.go(); } };
  while (tick < end && !(untilTick && tick >= untilTick)) {
    const at = w.start + Math.ceil((tick + 6) * 50 / 3); await evTo(at); await clock.run(at);
    for (let i = 0; i < 6 && tick < end; i++) { if (!c.over) c.record(word(tick)); tick++; }
    if (c.over && c.ended) break;
    if (tick % 60 === 0 && tick < end) { const m = c.markNow(toHex(sha256(new TextEncoder().encode('st' + tick))), tick); if (m && m.catch) m.catch(() => {}); }
    const d = c.drain(); if (d && d.catch) d.catch(() => {});
  }
  if (untilTick) return tick;
  if (!c.ended) c.coreWord({ state: 1, stateHash: toHex(sha256(new TextEncoder().encode('end'))), tick: end });
  const stop = clock.t + tail; await evTo(stop); await clock.run(stop);
  return tick;
}
/** One run of `end` ticks: `events` (w, c) -> [{ at: ms, go }], `setup` (w, c) before the first tick. -> { w, c, o } */
export async function run(clock, Client, { end = 1800, events, world, setup, home = 0, tail = 60000 } = {}) {
  clock.q = []; const w = new World(clock, world || {}), c = w.client(Client, home);
  await Promise.all([c.connectFirst().catch(() => {}), clock.run(clock.t + 500)]); w.start = clock.t;
  if (setup) setup(w, c);
  await play(clock, w, c, { end, tail, events: events ? events(w, c) : [] });
  const o = { fork: await w.fork(), batchFork: w.batchFork(), final: w.holders(end), ticks: w.seats.map((s) => s.next), status: c.status() };
  c.close(); return { w, c, o };
}
