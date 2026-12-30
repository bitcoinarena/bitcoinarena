// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SECOND PLAYER OF A NEXT BLOCK ROUND DRIVES TOO (kanban #7007): the more real round, two who drive. Only when the machine holds both games:
// under MIN_FPS frames a second in either, he drives nothing and leaves, a walk-away as before, so that the first player's run keeps its frames.
import { steerRun, WAY_B } from './steer.mjs';

export const MIN_FPS = 30;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Frames a second a game frame draws over three seconds; null when it cannot be asked. */
export const fpsIn = (f) => f.evaluate(() => new Promise((done) => {
  let n = 0; const t0 = performance.now(), tick = () => { n++; const ms = performance.now() - t0; if (ms < 3000) requestAnimationFrame(tick); else done(Math.round((n * 1000) / ms)); };
  requestAnimationFrame(tick);
})).catch(() => null);
/** The page and frame of this player's loaded game, or null. */
export async function gameFrame(ctx) {
  for (const pg of ctx.pages()) for (const f of pg.frames()) if (/\/play\//.test(f.url()) && await f.evaluate(() => !!window.unityInstance).catch(() => false)) return { pg, f };
  return null;
}
/** -> { drove: true, steer, fps } | { drove: false, why, fps }. `aFrame()`: the first player's game frame once his run is steered. */
export async function driveSecond({ ctx, aFrame, log, onNoCore = null, loadMs = 180000, aMs = 60000, way = WAY_B, minFps = MIN_FPS, run = steerRun, fps = fpsIn, find = gameFrame, stepMs = 1000 }) {
  let mine = null; for (const end = Date.now() + loadMs; !(mine = await find(ctx)) && Date.now() < end;) await sleep(stepMs);
  if (!mine) return { drove: false, why: 'his game did not load', fps: [] };
  let a = null; for (const end = Date.now() + aMs; !(a = aFrame()) && Date.now() < end;) await sleep(stepMs);
  const both = await Promise.all([a ? fps(a) : null, fps(mine.f)]);
  log('C', 'frames a second with two games open: A', both[0], 'B', both[1]);
  if (!(both[0] >= minFps && both[1] >= minFps)) return { drove: false, why: `frames a second A ${both[0]}, B ${both[1]}`, fps: both };
  return { drove: true, steer: await run({ pg: mine.pg, f: mine.f, log: (...x) => log('C', ...x), way, onNoCore }), fps: both };
}
