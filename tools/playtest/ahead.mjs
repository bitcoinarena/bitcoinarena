// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PILOT THAT LOOKS AHEAD (kanban #7581, for our own test player only): the game's core is deterministic, so the run as the page holds it is played on,
// beside the page, with a few choices of keys, and the one that lives and gets furthest is held. The keys still go through the page. No later price is
// known to it: none is fed in. The core itself is not in this repository's kit: AHEAD_CORE names the folder that holds it.
export const G = 65536, HORIZON = 180;
export const CHOICES = [[G, 0, 0, 0, 0], [G, -G, 0, 0, 0], [G, G, 0, 0, 0], [0, 0, 0, 0, 0]];   // on, left, right, coast
export const wordsOf = (keys) => [keys.includes('ArrowUp') ? G : 0, keys.includes('ArrowRight') ? G : keys.includes('ArrowLeft') ? -G : 0, 0, 0, 0];
export const keysOf = (w) => [...(w[0] ? ['ArrowUp'] : []), ...(w[1] > 0 ? ['ArrowRight'] : w[1] < 0 ? ['ArrowLeft'] : [])];

/** The truck of a state (pure). `S`: the core's state.js. */
export const truckOf = (S, st) => { const s = st.i32, T = S.O_TRUCK; return { x: s[T + S.T_X] / G, z: s[T + S.T_Z] / G, heading: ((s[T + S.T_HEADING] & 65535) * 360) / G, hp: s[T + S.T_HP] / G }; };

/** The words to hold now: `prev` are held for `lag` ticks more before a new choice takes effect. */
export function pick({ CORE, S, keysFor, way, st, side, prev, lag, choices = CHOICES }) {
  const old = wordsOf(keysFor(truckOf(S, st), side, way));
  const look = (choice, dur) => {
    const c = structuredClone(st); let k = prev;
    for (let d = 0; d < lag + HORIZON; d++) {
      if (d >= lag) { if (choice && d < lag + dur) k = choice; else if ((d - lag - (choice ? dur : 0)) % 12 === 0) k = wordsOf(keysFor(truckOf(S, c), side, way)); }
      CORE.step(c, k);
      const r = CORE.result(c).outcome; if (r) return r === 'DELIVERED' ? 1e9 - d : d * 1000;
    }
    const m = truckOf(S, c);
    // the way still to go: along his side to x 60, then straight to the door (the same length from both sides of x 60)
    const togo = m.x < 60 ? 60 - m.x + Math.hypot(110, 70) + 0.5 * Math.abs(Math.abs(m.z) - 70) : Math.hypot(170 - m.x, m.z);
    return 1e6 + m.hp * 300 - 100 * togo;
  };
  let best = { v: look(null, 0), w: old };
  for (const choice of choices) for (const dur of [30, 75]) { const v = look(choice, dur); if (v > best.v + 200) best = { v, w: choice }; }
  return best.w;
}

/** Runs in the play frame: everything of the core's state a step reads, as plain arrays. Reads only. */
export const snapIn = () => {
  const M = window.unityInstance && window.unityInstance.Module; if (!M) return null;
  const n = M.arenaRunNet || M.arenaNet, b = M.arenaCore || M.arena || M.blwp, st = b && b.st; if (!st || !st.i32) return null;
  return snapOf(st, n && n.client ? n.client.nextTick : 0);
  function snapOf(st, tick) {
    const a = (x) => (x ? Array.from(x) : null);
    return { tick, i32: a(st.i32), tape: a(st.tape), roundTape: st.roundTape ? [st.roundTape[0], st.roundTape[1]] : null, candles: a(st.candles), glide: a(st.glide),
      candleShift: st.candleShift, apron: st.apron, seamScroll: st.seamScroll, seamLo: st.seamLo, seamHi: st.seamHi, seamOlder: st.seamOlder, noCandleField: st.noCandleField,
      runTicks: st.runTicks, truck: st.truck, ground: st.ground && { cols: st.ground.cols, rows: st.ground.rows, h: a(st.ground.h) }, solids: st.solids && { n: st.solids.n, box: a(st.solids.box) },
      armour: st.armour && { n: st.armour.n, xz: a(st.armour.xz), h: a(st.armour.h) } };
  }
};

/** A core state that steps as the snapshot's did: a fresh one (`template`) with everything of the snapshot written into it. */
export function stateFrom(template, p) {
  const st = structuredClone(template), arr = (x) => Int32Array.from(x);
  st.i32.set(p.i32);
  if (p.tape) st.tape = arr(p.tape);
  if (p.roundTape) st.roundTape = [...p.roundTape];
  for (const k of ['candles', 'glide']) if (p[k]) st[k] = arr(p[k]);
  for (const k of ['candleShift', 'apron', 'seamScroll', 'seamLo', 'seamHi', 'seamOlder', 'noCandleField', 'runTicks', 'truck']) if (p[k] !== undefined) st[k] = p[k];
  if (p.ground) st.ground = { ...st.ground, cols: p.ground.cols, rows: p.ground.rows, h: arr(p.ground.h) };
  if (p.solids) st.solids = { n: p.solids.n, box: arr(p.solids.box) };
  if (p.armour) st.armour = { n: p.armour.n, xz: arr(p.armour.xz), h: arr(p.armour.h) };
  return st;
}

/**
 * THE FIRST SECONDS, PLANNED BEFORE THE START (kanban #7581): from the state the page holds before the first tick, the truck is loaded as it usually is
 * (the price is not known and none is fed), stands until DRIVE_AT, then the pilot's choices are taken one after another with no delay.
 * -> the words of each tick after he began to drive, PLAN_TICKS of them.
 */
export const DRIVE_AT = 100, PLAN_TICKS = 600, USUAL_LOAD = Object.freeze([29, 214744, 20, 242480]);
export function plan({ CORE, S, keysFor, way, st: from, side, choices = CHOICES, ticks = PLAN_TICKS }) {
  const st = structuredClone(from), out = [], loaded = st.i32[S.O_SCORE + S.S_CARGO] > 0;
  const load = CORE.eventsOf({ loads: loaded ? [] : [USUAL_LOAD] });
  for (let t = st.i32[S.O_TICK]; t < DRIVE_AT; t++) { load.before(st, t); CORE.step(st, [0, 0, 0, 0, 0]); }
  let held = wordsOf(['ArrowUp']);
  for (let d = 0; d < ticks; d++) {
    if (d % 30 === 0) held = pick({ CORE, S, keysFor, way, st, side, prev: held, lag: 0, choices });
    out.push(held); CORE.step(st, held);
    if (CORE.result(st).outcome) break;
  }
  return out;
}

/**
 * The pilot in a process of its own. -> ask(snap, prevKeys, lag) -> the keys to hold, or null; ask.plan(snap) -> the keys of each tick from the first
 * driving one, or null; ask.ready, ask.stop().
 */
export async function aheadPilot(core, { log = () => {} } = {}) {
  const { fork } = await import('node:child_process');
  const c = fork(new URL('./ahead-child.mjs', import.meta.url), [], { serialization: 'advanced', env: { ...process.env, AHEAD_CORE: core }, execArgv: [] }), wait = new Map();
  let id = 0, up = null; const ready = new Promise((r) => { up = r; });
  c.on('message', (m) => { if (m.ready) return up(true); const done = wait.get(m.id); wait.delete(m.id); if (m.why) log('AHEAD', 'failed:', m.why); if (done) done(m); });
  c.on('exit', () => { up(false); for (const done of wait.values()) done({}); wait.clear(); });
  c.unref(); c.channel?.unref();
  const send = (msg) => new Promise((done) => { if (!c.connected) return done({}); wait.set(++id, done); c.send({ id, ...msg }); });
  const ask = (snap, prev, lag) => send({ kind: 'pick', snap, prev, lag }).then((m) => m.keys || null);
  ask.plan = (snap) => send({ kind: 'plan', snap }).then((m) => { if (m.plan) log('AHEAD', `planned ${m.plan.length} ticks in ${m.ms} ms`); return m.plan || null; });
  ask.ready = ready; ask.stop = () => c.kill();
  return ask;
}
