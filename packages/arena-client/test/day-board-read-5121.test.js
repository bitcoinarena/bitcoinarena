// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5121 (owner playtest 2026-12-16 ~16:15Z, Orange Pill Run: "Joining a round failed: too few of the round's nodes said its day: try again in
// a minute"; measured at the same time: every seat's GET /day-board answered with its day and level, but one in 4.3 s and one in 14.7 s): the page
// asked every node at once and gave up after 10 s. The read now waits up to DAY_BOARD_WAIT_MS (30 s) - still ending as soon as one more than the
// majority of the round's seats answered with the day's level, or every node answered - says which nodes answered and how fast, and the page reads
// once more before it shows the error.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readDayBoards, DAY_BOARD_WAIT_MS } from '../src/day-entry.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const BUNDLE = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
const ROUND = 'ab'.repeat(32);
const key = (i) => String(i).repeat(64).slice(0, 64).replace(/[^0-9a-f]/g, 'a');

// a fake clock: timers fire in order of their time; fetches answer after their delay (null: never within their wait)
const clock = () => {
  let t = 0; const timers = [];
  const setTimer = (fn, ms) => { const h = { at: t + ms, fn }; timers.push(h); return h; };
  const clearTimer = (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); };
  const run = async () => { await new Promise((r) => setImmediate(r)); for (let n = 0; n < 1000 && timers.length; n++) { timers.sort((a, b) => a.at - b.at); const h = timers.shift(); t = h.at; h.fn(); await new Promise((r) => setImmediate(r)); } };
  return { now: () => t, setTimer, clearTimer, run };
};
const fetcher = (c, plan) => (url, waitMs) => new Promise((resolve) => {
  const p = plan[url];
  if (!p || p.ms === null || p.ms > waitMs) { c.setTimer(() => resolve(null), waitMs); return; }
  c.setTimer(() => resolve(p.board), p.ms);
});
const board = (i) => ({ node: key(i), level: 'L', day: { attempts: 3 } });

test('#5121 the day-board read waits up to 30 s for the majority, then ends at once', async () => {
  assert.equal(DAY_BOARD_WAIT_MS, 30000);
  const c = clock();
  const nodes = ['https://n1', 'https://n2', 'https://n3', 'https://n4', 'https://n5', 'https://n6', 'https://n7'];
  const u = (n) => n + '/day-board?round=' + ROUND;
  // 7 seats, need 4 (+1): four fast, one at 4.3 s, one at 14.7 s, one never
  const plan = { [u(nodes[0])]: { ms: 100, board: board(1) }, [u(nodes[1])]: { ms: 150, board: board(2) }, [u(nodes[2])]: { ms: 120, board: board(3) },
    [u(nodes[3])]: { ms: 4300, board: board(4) }, [u(nodes[4])]: { ms: 14700, board: board(5) }, [u(nodes[5])]: { ms: null }, [u(nodes[6])]: { ms: 180, board: board(6) } };
  const p = readDayBoards({ nodes, roundIdHex: ROUND, needBoards: 4, fetchJson: fetcher(c, plan), nowMs: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  await c.run();
  const got = await p;
  assert.equal(got.boards.length, 5, 'the four fast and the 4.3 s one: one more than the majority');
  assert.equal(got.ms, 4300, 'ended at the 5th distinct level, not at 10 or 30 s');
  assert.equal(got.answered.length, 5);
  assert.deepEqual(got.answered.map((a) => a.ms).sort((a, b) => a - b), [100, 120, 150, 180, 4300]);
  assert.ok(got.answered.every((a) => typeof a.url === 'string' && a.level === true));
});

test('#5121 a seat at 14.7 s still counts (the old read ended at 10 s)', async () => {
  const c = clock();
  const nodes = ['https://n1', 'https://n2', 'https://n3', 'https://n4'];
  const u = (n) => n + '/day-board?round=' + ROUND;
  const plan = { [u(nodes[0])]: { ms: 100, board: board(1) }, [u(nodes[1])]: { ms: 14700, board: board(2) }, [u(nodes[2])]: { ms: 200, board: board(3) }, [u(nodes[3])]: { ms: null } };
  const p = readDayBoards({ nodes, roundIdHex: ROUND, needBoards: 3, fetchJson: fetcher(c, plan), nowMs: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  await c.run();
  const got = await p;
  assert.equal(got.boards.length, 3);
  assert.equal(got.ms, 30000, 'not one more than the majority: waited the full 30 s for the last');
  assert.ok(got.answered.some((a) => a.ms === 14700));
});

test('#5121 the page reads again once before "too few", and says who answered', () => {
  const i = PAGE.indexOf('const needBoards = ');
  const body = PAGE.slice(i, PAGE.indexOf('entry0 = Object.assign({}, entry0, { attempt: plan.attempt', i));
  assert.match(body, /DAY_BOARD_KEPT_MS \? 1 : 0; read <= 2; read\+\+\) \{/);   // kanban #5990: 0 is the board read before the tap
  assert.match(body, /return ARENACLIENT\.readDayBoards\(\{ nodes, roundIdHex, needBoards, fetchJson \}\);/);
  assert.match(body, /console\.log\('\[arena\] #5121 day board: ' \+ got\.boards\.length \+ ' of ' \+ nodes\.length \+ ' seats in ' \+ got\.ms \+ ' ms'/);
  assert.match(body, /if \(plan\.ok \|\| read === 2 \|\| \(read > 0 && !\/too few\/\.test\(String\(plan\.why\)\)\)\) break;/);
  assert.match(body, /if \(!plan\.ok\) throw new Error\(plan\.why\);/);
  assert.doesNotMatch(body, /setTimeout\(end, 10000\)/, 'no 10 s end');
  assert.match(BUNDLE, /readDayBoards: readDayBoards, DAY_BOARD_WAIT_MS: DAY_BOARD_WAIT_MS,/);
});
