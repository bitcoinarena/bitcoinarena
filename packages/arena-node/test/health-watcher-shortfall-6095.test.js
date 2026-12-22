// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6095: the health watcher reads attestShortfalls from every seat's GET /duty and alerts each short round once, naming the
// seats that owed a word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, pass } from '../tools/health-watcher.mjs';

const NOW = Date.UTC(2026, 11, 22, 12, 5, 50);
const CFG = config({ HW_STATE: '/nonexistent/hw.json' }, []);
const SEATS = [...CFG.testHost, ...CFG.mac];
const keyOf = (i) => String(i + 10).repeat(32);
const STRANGER = 'ee'.repeat(32);
const entry = (over = {}) => ({ round: 'ab'.repeat(32), game: 'btc-updown-15m', held: 3, needed: 5, endedAtMs: NOW - 11 * 60000,
  owed: [keyOf(2), keyOf(8), STRANGER], ...over });

// `lists`: seat index -> its attestShortfalls; every other seat answers /duty without the field
function world(lists) {
  const w = { now: NOW, lists, posts: [] };
  w.io = {
    now: () => w.now,
    loadavg: async () => [1, 1, 1],
    identity: async (base) => ({ ok: true, key: keyOf(SEATS.indexOf(base)) }),
    get: async (base, path) => {
      if (path === '/duty') { const l = w.lists[SEATS.indexOf(base)]; return { ok: true, body: { days: [], ...(l ? { attestShortfalls: l } : {}) } }; }
      if (path === '/rounds?next=8') return { ok: true, body: { games: [], rounds: [] } };
      if (path === '/pending') return { ok: true, body: { tip: w.now, txs: [] } };
      return { ok: false, why: 'HTTP 404' };
    },
    units: async () => ({}),
    post: async (text) => { w.posts.push(text); },
  };
  return w;
}
const run = async (w, state) => { const r = await pass(w.io, CFG, state); w.now += 180000; return r.state; };

test('#6095 one alert per short round: names the owing seats, not again on the next pass or after a restart, never resolved', async () => {
  // seat 4 (no duty seat) lists it; seat 5 could not reach seat 3, seat 4 could
  const w = world({ 3: [entry()], 4: [entry({ held: 2, owed: [keyOf(2), keyOf(8), keyOf(3), STRANGER] })] });
  let st = await run(w, {});
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  assert.equal(w.posts[0], [
    '[health-watcher] #6095 @owner PROBLEM: round abababab (Up/Down) VOID: 3 of 5 attestor words',
    '• no word from: seat 3, second-host seat 2, node eeeeeeee',
    'Tried: nothing (read-only)',
    'Needs: the [attest] lines of those seats read, see #6095'].join('\n'));
  st = await run(w, st);
  st = await run(w, JSON.parse(JSON.stringify(st)));
  // the round leaves the list of 20
  w.lists = { 3: [] };
  for (let i = 0; i < 4; i++) st = await run(w, st);
  w.now += 2 * 3600000;
  w.lists = { 3: [entry()] };
  st = await run(w, st);
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
});

test('#6095 a failed post is tried again; an old round and a malformed entry raise nothing', async () => {
  const w = world({ 0: [entry(), entry({ round: 'cd'.repeat(32), endedAtMs: NOW - 9 * 24 * 3600000 }), entry({ round: 'no', held: '@owner' }), null] });
  const post = w.io.post;
  w.io.post = async () => { throw new Error('chat HTTP 502'); };
  const st = await run(w, {});
  w.io.post = post;
  await run(w, st);
  assert.equal(w.posts.length, 1, w.posts.join('\n---\n'));
  assert.match(w.posts[0], /round abababab/);
});
