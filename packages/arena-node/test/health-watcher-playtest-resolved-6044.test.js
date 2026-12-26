// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6044: the watcher said RESOLVED for a play test whose line was still red - every run was its own alert key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playableProblems } from '../tools/health-watcher-playable.mjs';
import { alertsDue } from '../tools/health-watcher.mjs';

const H = 3600000, T0 = Date.UTC(2026, 11, 21, 13, 20);
const run = (atMs, steps) => ({ kind: 'playtest-5112', atMs: String(atMs), endMs: String(atMs + 300000), trigger: 'cycle',
  ok: steps.every((s) => s.ok), steps, failed: steps.filter((s) => !s.ok) });
const red = (name) => ({ name, ok: false, step: 'play', why: 'no chain' });
const green = (name) => ({ name, ok: true, step: 'done' });
const cfg = { chat: { mention: '@owner' }, repeatMs: H };

function passes(f, st, nowMs) {
  const problems = [];
  playableProblems({ ...f, duty: [], lists: [], nowMs }, { problems, streak: () => 2, confirm: 2, nowMs });
  const due = alertsDue(problems, st, cfg, nowMs);
  for (const p of problems) if (p.alert && !st.alerts[p.key]) st.alerts[p.key] = { ticket: p.ticket, title: p.title, firstMs: nowMs, lastMs: nowMs };
  for (const d of due) if (d.kind === 'resolved') delete st.alerts[d.key];
  return due;
}

test('#6044 the same line red in the next run: no RESOLVED; a later green run of that line: RESOLVED; an untested line stays open', () => {
  const st = { alerts: {} };
  const first = run(T0, [green('rps-paid'), red('updown-paid'), red('nextblock-paid')]);
  assert.equal(passes({ playtest: first }, st, T0 + 6e5).filter((d) => d.kind === 'new').length, 2, 'two red lines: two alerts');
  // the next run tests only Next Block, red again
  const second = run(T0 + H, [red('nextblock-paid')]);
  let all = [];
  for (let i = 1; i <= 3; i++) all = all.concat(passes({ playtest: second }, st, T0 + H + i * 6e5));
  assert.deepEqual(all.filter((d) => d.kind === 'resolved'), [], 'nothing resolved: Next Block is red again, Up or Down was not tested');
  // a third run passes Up or Down and Next Block
  const third = run(T0 + 2 * H, [green('updown-paid'), green('nextblock-paid')]);
  all = [];
  for (let i = 1; i <= 3; i++) all = all.concat(passes({ playtest: third }, st, T0 + 2 * H + i * 6e5));
  const res = all.filter((d) => d.kind === 'resolved').map((d) => d.text);
  assert.equal(res.length, 2);
  assert.ok(res.some((t) => /nextblock-paid/.test(t)) && res.some((t) => /updown-paid/.test(t)), res.join(' | '));
});
