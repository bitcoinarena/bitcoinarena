// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6104: a seat that answers nobody for 60 s is said once, between the watcher's passes; a shorter pause, a roll and an announced window are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../tools/health-watcher.mjs';
import { silentConfig, silentRound } from '../tools/health-watcher-silent.mjs';

const A = 'http://127.0.0.1:31221', B = 'http://127.0.0.1:31231';
function world({ planned = [], rolls = [] } = {}) {
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_HOST_SEATS: `${A},${B}`, HW_MAC_SEATS: 'http://192.0.2.226:6221' }, []);
  const w = { now: Date.UTC(2026, 11, 22, 9, 46, 0), down: [], posts: [], log: [], state: {} };
  const io = { now: () => w.now, identity: async (b) => (w.down.includes(b) ? { ok: false, why: 'no answer in 10 s' } : { ok: true }), post: async (t) => { w.posts.push(t); }, planned: async () => planned, rolls: async () => rolls };
  w.run = async (seconds) => { for (let i = 0; i < seconds; i += 15) { w.now += 15000; await silentRound(io, cfg, silentConfig({}), w.state, (l) => w.log.push(JSON.parse(l))); } };
  return w;
}

test('a seat silent for 147 s is said once, after a minute; its end is logged', async () => {
  const w = world();
  await w.run(30); w.down = [B];
  await w.run(45);
  assert.equal(w.posts.length, 0, 'not before 60 s');
  await w.run(105);
  assert.equal(w.posts.length, 1);
  assert.match(w.posts[0], /^\[health-watcher\] #6104 @\S+ seat 2 silent for 60 s: GET \/identity gave no answer \(no answer in 10 s\)/);
  w.down = []; await w.run(15);
  assert.equal(w.log.at(-1).hw, 'seat answers again');
  assert.equal(w.log.at(-1).silentS, 165);
  w.down = [B]; await w.run(120);
  assert.equal(w.posts.length, 1, 'the same seat again only after HW_REPEAT_MIN');
});

test('a pause under a minute is not said; two silent seats are one message; a roll and an announced window say nothing', async () => {
  const short = world(); await short.run(15);
  short.down = [A]; await short.run(45); short.down = []; await short.run(60);
  assert.equal(short.posts.length, 0);
  const two = world(); await two.run(15); two.down = [A, B]; await two.run(90);
  assert.equal(two.posts.length, 1);
  assert.match(two.posts[0], /seat 1 silent for 60 s, seat 2 silent for 60 s/);
  const roll = world({ rolls: ['roll-42.service'] }); await roll.run(15); roll.down = [A]; await roll.run(120);
  assert.equal(roll.posts.length, 0);
  const told = world({ planned: [{ what: 'seat 1', fromMs: 0, untilMs: Date.UTC(2026, 11, 23) }] }); await told.run(15); told.down = [A]; await told.run(120);
  assert.equal(told.posts.length, 0);
});
