// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7433: the load of arena-curve.js was lost on a phone's line and nothing loaded it again - no round's key, no check, and words that
// named a curve. The page loads it again, the join waits for that with its own words and bar, and a failure is said plainly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');

function loader(outcomes) {
  const at = PAGE.indexOf('<!-- A LOST LOAD OF THE CURVE IS LOADED AGAIN');
  assert.ok(at > PAGE.indexOf('<script src="arena-curve.js"></script>'), 'right after the curve\'s own tag');
  const code = /<script>([\s\S]*?)<\/script>/.exec(PAGE.slice(at))[1];
  const loads = [], win = {}, timers = [], limits = [];
  // outcome: true it comes, false it fails, 'silent' neither ever
  const document = { createElement: () => ({ remove() {} }), head: { appendChild: (s) => { loads.push(s.src); const ok = outcomes[loads.length - 1]; if (ok === 'silent') return; queueMicrotask(() => { if (ok) { win.ARENA_CURVE = { pointX() {} }; s.onload(); } else s.onerror(); }); } } };
  const later = (f, ms) => { const t = { f, ms }; (ms === 10000 ? limits : timers).push(t); return t; };
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'Promise', code)(win, document, later, (t) => { if (t) t.off = true; }, Promise);
  const tick = async () => { for (let i = 0; i < 8; i++) await null; };
  return { win, loads, timers, limits, tick };
}

test('#7433 a lost load is asked again by itself until it is there, five times at most', async () => {
  const l = loader([false, false, true]);
  await l.tick(); assert.equal(l.loads.length, 1); assert.deepEqual(l.timers.map((t) => t.ms), [3000]);
  l.timers.shift().f(); await l.tick(); l.timers.shift().f(); await l.tick();
  assert.equal(l.loads.length, 3); assert.ok(l.win.ARENA_CURVE); assert.equal(l.timers.length, 0);
  assert.deepEqual(l.loads, ['arena-curve.js', 'arena-curve.js', 'arena-curve.js']);
  const never = loader([false, false, false, false, false, false, false]);
  for (let i = 0; i < 6; i++) { await never.tick(); if (never.timers.length) never.timers.shift().f(); }
  assert.equal(never.loads.length, 5);
});

test('#7433 a load that neither comes nor fails counts as lost after 10 s and is asked again', async () => {
  const l = loader(['silent', true]);
  await l.tick(); assert.equal(l.loads.length, 1); assert.deepEqual(l.limits.map((t) => t.ms), [10000]);
  const waits = l.win.ARENA_CURVE_AGAIN(); l.limits[0].f();
  assert.equal(await waits, false); await l.tick(); assert.equal(l.timers.length, 1, 'asked again');
  l.timers.shift().f(); await l.tick(); assert.equal(l.loads.length, 2); assert.ok(l.win.ARENA_CURVE);
  assert.equal(l.limits[1].off, true, 'a load that came stops its limit');
});

test('#7433 loaded already: nothing is asked; two asks at once are one load', async () => {
  const l = loader([true]);
  const a = l.win.ARENA_CURVE_AGAIN(), b = l.win.ARENA_CURVE_AGAIN();
  assert.equal(await a, true); assert.equal(await b, true); assert.equal(l.loads.length, 1);
  assert.equal(await l.win.ARENA_CURVE_AGAIN(), true); assert.equal(l.loads.length, 1);
});

test('#7433 the join waits for the load with its own words, then says plainly what is wrong', async () => {
  const at = PAGE.indexOf('      if (!window.ARENA_CURVE || typeof window.ARENA_CURVE.pointX !== \'function\') {\n        // kanban #7433');
  assert.ok(at > 0);
  const block = PAGE.slice(at, PAGE.indexOf('\n      }\n', at) + 8);
  const run = async (comes) => {
    const j = { round: 'r1' }, seen = [], win = { ARENA_JOIN: j, ARENA_CURVE_AGAIN: async () => { seen.push(j.lockWait); if (comes) win.ARENA_CURVE = { pointX() {} }; return comes; } };
    const f = new Function('window', 'named', `return (async () => { ${block} return 'on'; })();`);
    return { out: await f(win, { roundIdHex: 'r1' }).catch((e) => e.message), seen, j };
  };
  const ok = await run(true);
  assert.equal(ok.out, 'on'); assert.match(ok.seen[0], /did not load\. Loading it again/); assert.equal(ok.j.lockWait, null);
  const no = await run(false);
  assert.equal(no.out, 'a part of this page did not load. Check your connection');
  assert.doesNotMatch(no.out, /curve|key/);
});
