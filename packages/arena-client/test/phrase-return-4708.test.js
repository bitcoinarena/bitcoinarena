// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4708 (the RPS v16 live run 2026-12-13 02:2xZ, seat 2 /site/): the round's hoster opened the confirmation window on the player's node
// (?confirm=), which took the phrase while the playing tab was at the hoster; the tab came back (?returned=) and, the phrase held by that
// window, dropped it - "Create a new wallet". The returning tab now asks the confirmation window to give the phrase back and waits for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';

const PAGE_URL = new URL('../../../src/arena-ui/index.html', import.meta.url);
const html = readFileSync(PAGE_URL, 'utf8');
const from = html.indexOf('function arenaSeedKeeper(');
const Keeper = pageFunction(PAGE_URL, [], html.slice(from, html.indexOf('\n    try {\n      window.ARENA_SEED_KEEPER', from)), '; return arenaSeedKeeper;')();
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), map: m }; };
const settle = () => new Promise((r) => setTimeout(r, 10));

function locksWithRelease() {
  const held = new Map(); const queue = new Map();
  const grant = (name, cb, done) => { const h = { done }; held.set(name, h); Promise.resolve().then(() => cb({ name })).then((v) => { if (held.get(name) === h) { held.delete(name); next(name); } done(v); }); };
  const next = (name) => { const q = queue.get(name); if (q && q.length) { const w = q.shift(); grant(name, w.cb, w.done); } };
  return {
    held, query: async () => ({ held: [...held.keys()].map((name) => ({ name })) }),
    release(name) { if (held.delete(name)) next(name); },   // the holding window closed or reloaded
    request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {}; }
      return new Promise((done) => {
        if (!held.has(name)) { grant(name, cb, done); return; }
        if (opts.ifAvailable) { Promise.resolve().then(() => cb(null)).then(done); return; }
        if (!queue.has(name)) queue.set(name, []); queue.get(name).push({ cb, done });
      });
    },
  };
}
/** BroadcastChannel between the windows of one origin. */
function channels() { const all = []; return () => { const c = { onmessage: null, postMessage: (d) => { for (const o of all) if (o !== c && o.onmessage) setTimeout(() => o.onmessage({ data: d }), 0); } }; all.push(c); return c; }; }

test('#4708 back from a round, the tab gets its phrase from the confirmation window instead of dropping it', async () => {
  const L = store(), locks = locksWithRelease(), ch = channels();
  const SEED = 'ab'.repeat(32), name = 'arena.phrase.' + SEED.slice(0, 16);
  let clock = 1000;
  // the confirmation window (?confirm=) holds the phrase
  const T1 = store(); T1.setItem('arena.player.seed', SEED); T1.setItem('arena.player.seed.from', 'imported');
  let gaveUp = 0;
  const confirmWin = Keeper({ L, T: T1, now: () => clock, every: () => {}, on: () => {}, random: () => 'tabC', locks, reload: () => {}, confirming: true, channel: ch(),
    giveUp: () => { gaveUp++; locks.release(name); } });
  await settle();
  assert.ok(locks.held.has(name), 'the confirmation window holds the phrase');
  // the playing tab comes back (?returned=) with the same phrase in its tab storage
  const T2 = store(); T2.setItem('arena.player.seed', SEED);
  let reloads = 0;
  const back = Keeper({ L, T: T2, now: () => clock, every: () => {}, on: () => {}, random: () => 'tabB', locks, reload: () => { reloads++; }, returning: true, channel: ch() });
  await settle(); await settle();
  assert.equal(gaveUp, 1, 'the confirmation window was asked and gave the phrase back');
  assert.equal(reloads, 0, 'the returning tab did not drop its phrase');
  assert.equal(T2.getItem('arena.player.seed'), SEED);
  assert.equal(back.state(), 'held');
  void confirmWin;
});

test('#4708 a tab that is not returning from a round still drops a phrase another live tab holds (one tab per phrase, #1164)', async () => {
  const L = store(), locks = locksWithRelease(), ch = channels();
  const SEED = 'cd'.repeat(32);
  const T1 = store(); T1.setItem('arena.player.seed', SEED);
  Keeper({ L, T: T1, now: () => 1, every: () => {}, on: () => {}, random: () => 'a', locks, reload: () => {}, channel: ch() });
  await settle();
  const T2 = store(); T2.setItem('arena.player.seed', SEED);
  let reloads = 0;
  Keeper({ L, T: T2, now: () => 1, every: () => {}, on: () => {}, random: () => 'b', locks, reload: () => { reloads++; }, channel: ch() });
  await settle();
  assert.equal(reloads, 1); assert.equal(T2.getItem('arena.player.seed'), null);
});
