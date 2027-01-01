// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A round entered and never played (kanban #8603): its row says so and offers no replay; a played one, and one the nodes do not agree on, stay as they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askUnplayed, lookUnplayed, neverPlayed, replayEndpoints } from '../src/unplayed.js';

const HTML = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const R = 'd0'.repeat(32), E = 'e1'.repeat(32), SEATS = [1, 2, 3, 4, 5].map((i) => `https://seat${i}.example`);
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } }; };
/** seat i: { outcome, run: 200 | 404 | 503 } or null for a silent one */
const net = (seats, asked = []) => async (url) => {
  asked.push(url);
  const u = new URL(url), i = Number(u.hostname.match(/\d+/)[0]) - 1, s = seats[i];
  if (u.pathname === '/replay/nodes') return new Response(JSON.stringify({ stable: [], endpoints: SEATS }));
  if (!s) throw new Error('silent');
  if (u.pathname === '/standing') return new Response(JSON.stringify({ outcome: s.outcome }));
  return new Response('x', { status: s.run });
};
const all = (s) => SEATS.map(() => s), ask = (seats) => askUnplayed({ round: R, entry: E, endpoints: SEATS, fetcher: net(seats) });
const NO = { outcome: 'FORFEIT', run: 404 }, LEFT = { outcome: 'FORFEIT', run: 200 }, DONE = { outcome: 'DELIVERED', run: 200 };

test('never played: more than half of the nodes say FORFEIT and hold no run', async () => {
  assert.equal(await ask(all(NO)), 'never');
  assert.equal(await ask([NO, NO, NO, null, null]), 'never');
  assert.equal(await ask([NO, NO, null, null, null]), null, 'two of five are not enough');
  assert.equal(await ask(all({ outcome: 'FORFEIT', run: 503 })), null, 'a node that cannot answer is no "no run"');
});
test('a run that began is played, also when it was given up, and when one node alone holds it', async () => {
  assert.equal(await ask(all(DONE)), 'played');
  assert.equal(await ask(all(LEFT)), 'played');
  assert.equal(await ask([LEFT, NO, NO, NO, NO]), 'played');
  assert.equal(await ask(all({ outcome: 'VOID', run: 404 })), 'played', 'a void round is no round he missed');
});
test('the look asks once, keeps the answer, waits for a fresh round and repaints once', async () => {
  const st = store(), asked = []; let painted = 0;
  const look = (rows, now) => lookUnplayed({ rows, store: st, nodes: ['wss://seat1.example/'], now: () => now, fetcher: net(all(NO), asked), onFound: () => { painted++; } });
  const row = { kind: 'stake', round: R, entry: E, atMs: 1e12 };
  await look([row], 1e12 + 60000); assert.equal(asked.length, 0, 'a round still running is not asked for');
  assert.equal(neverPlayed(st, E), false);
  await look([row, { kind: 'deposit', atMs: 1 }], 1e12 + 600000);
  assert.equal(neverPlayed(st, E), true); assert.equal(painted, 1);
  const n = asked.length; await look([row], 1e12 + 9e5); assert.equal(asked.length, n); assert.equal(painted, 1);
});
test('a broken store and no nodes change nothing', async () => {
  assert.equal(neverPlayed({ getItem: () => '{broken' }, E), false);
  assert.equal(neverPlayed({ getItem: () => '{}' }, 'toString'), false);
  assert.deepEqual(await replayEndpoints({ round: R, nodes: [], fetcher: net([]) }), []);
});
test('the row: "Never played round", no replay; every other stake keeps its replay', () => {
  const a = HTML.indexOf('      const WHAT = (r, sat) => '), end = "          : String(r.kind || 'entry')", win = { ARENA_NEVER_PLAYED: (r) => r.entry === E };
  const WHAT = new Function('gameTitleOf', 'stakeEntered', 'window', 'return ' + HTML.slice(a + '      const WHAT = '.length, HTML.indexOf(end + ';\n', a) + end.length))((n) => n, () => false, win);
  assert.equal(WHAT({ kind: 'stake', round: R, entry: E }, String), 'Never played round d0d0d0d0');
  assert.equal(WHAT({ kind: 'stake', round: R, entry: 'ab' }, String), 'Stake · round d0d0d0d0');
  const at = HTML.indexOf('onOpen: r.kind === '), open = new Function('r', 'window', 'openReplay', 'return ' + HTML.slice(at + 'onOpen: '.length, HTML.indexOf(', tx:', at)));
  assert.equal(open({ kind: 'stake', entry: E }, win, () => 'go'), null);
  assert.equal(open({ kind: 'stake', entry: 'ab' }, win, () => 'go'), 'go');
  assert.ok(!HTML.includes('prefetchReplayNodes('), 'the lobby calls no function it does not have');
});
