// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3793, feedback #518: the intro said "BTC $59,014 ▼ 4.7% in 24 h" and the run seconds later "BTC $59,741  24 h -2.4%". The intro read the
// practice chart built into the page (20 Nov: last close 59,013.52, open 61,911.58), the run the round's own day - each called "24 h", as if both were
// today's price. Both lines now come from one function over the chart they show, and name its UTC day: one chart says one thing in both places,
// two charts are told apart.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chartPrice } from "../client/src/screens.js";
import { buildLevel } from "../src/sim/level.js";

const PRACTICE = (() => {
  const html = fs.readFileSync(new URL("../client/dist/index.html", import.meta.url), "utf8");
  return JSON.parse(/window\.OPR_DAY = window\.OPR_DAY \|\| (\{.*?\});\n/.exec(html)[1]);
})();
// a round's day, as the service sends it: [t, o, h, l, c] every 30 min, its own open and close
const ROUND = Array.from({ length: 48 }, (_, i) => { const t = 1795996800 + i * 1800, o = 61210 - i * 31, c = o - 31 + (i === 47 ? 30 : 0); return [t, o, Math.max(o, c) + 20, Math.min(o, c) - 20, c]; });

test("feedback #518: the practice chart is said with its day - $59,014, ▼ 4.7% on 20 Nov - not 'in 24 h'", () => {
  const p = chartPrice(PRACTICE.candles);
  assert.equal(p.usd, "$59,014");
  assert.equal(p.move, "▼ 4.7%");
  assert.equal(p.day, "20 Nov");
  assert.equal(p.text, "BTC $59,014  20 Nov ▼ 4.7%");
});

test("the intro and the run say the same for the same chart: the level's candles read as the raw candles", () => {
  for (const cs of [PRACTICE.candles, ROUND]) {
    const L = buildLevel(cs, 7);
    assert.deepEqual(chartPrice(L.meta), chartPrice(cs));
  }
  const r = chartPrice(ROUND);
  assert.equal(r.day, "30 Nov");
  assert.notEqual(r.text, chartPrice(PRACTICE.candles).text, "another day is told apart by its day");
});

test("the page's two price lines are this function's: the intro (main.js) and the HUD (render.js) no longer count their own '24 h'", () => {
  const main = fs.readFileSync(new URL("../client/src/main.js", import.meta.url), "utf8");
  const render = fs.readFileSync(new URL("../client/src/render.js", import.meta.url), "utf8");
  assert.match(main, /chartPrice\(DAY\.candles\)/);
  assert.match(render, /chartPrice\(L\.meta\)/);
  assert.doesNotMatch(main + render, /in 24 h|"  24 h "/);
  assert.equal(chartPrice([]), null);
});
