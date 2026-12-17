// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r90-game-h2h-1 (malicious game author; gap in #1691 / #3558 / #3841). #1691 bounded a core's answer at ANSWER_MAX
// (4 MB) "which parses in well under ASK_MS", and #3558/#3841 bounded the $big and $u8 tags. But revive() (core-sandbox.js) is
// JSON.parse WITH A REVIVER, called once per value, in the seat's OWN thread (verify.js #headToHeadClose -> callAsync('decide')).
// A head-to-head game seating 3 players with 32 moves (manifest bounds allow 16 x 32) passes the plugin trial: the trial tries at most
// ~2000 move sets, so its decide answers clean verdicts for every set it is shown and appends ~2 M padding values for a trigger set it
// is not (its author's own three entries in a free round reveal it). headToHeadResults reads only the entries' keys, so the close
// succeeds - and every hosting seat's event loop is held about a second per such round. Safe behaviour: the seat's event loop is not
// held for one core answer beyond a small bound (100 ms, core-sandbox.js KEPT_FREE_MS) - e.g. a budget of revived values per answer,
// or a decide answer shape/size checked before it is parsed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, SINGLE_ENTRY } from '../src/core-sandbox.js';
import { trialRun } from '../src/plugin-trial.js';
import { RESULT_TYPE, PAYOUT_RULE } from '../../arena-protocol/src/manifest.js';

const ADAPTER = `const PAD = new Array(2096000).fill(0);
export const DECIDE = { name: 'pad', decide(moves) {
  const out = {};
  let best = 0; for (const m of moves) if (m.move > best) best = m.move;
  for (const m of moves) out[m.key] = m.move === best ? 'WIN' : 'LOSS';
  if (moves.length === 3 && moves[0].move === 29 && moves[1].move === 30 && moves[2].move === 31) out.pad = PAD;
  return out; } };`;
const manifest = { gameName: 'pad', resultType: RESULT_TYPE.HEAD_TO_HEAD, payoutRule: PAYOUT_RULE.RANK_CURVE, players: 3, moveCount: 32, minScore: 2 };

test('r90-game-h2h-1: a decide answer padded with 2 M values inside ANSWER_MAX does not hold the seat thread', async () => {
  const trial = trialRun(ADAPTER, manifest, { ms: 20000 });   // a generous deadline: this test machine is loaded; the seat's is TRIAL_MS
  console.log(`  plugin trial: ${trial.ok ? `passed (${trial.cases} cases)` : `refused: ${trial.why}`}`);
  const box = loadCore({ files: new Map([[SINGLE_ENTRY, ADAPTER]]), entry: SINGLE_ENTRY });
  try {
    const moves = [{ key: 'aa'.repeat(32), move: 29 }, { key: 'bb'.repeat(32), move: 30 }, { key: 'cc'.repeat(32), move: 31 }];
    let worst = 0, last = performance.now();
    const tick = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; }, 5);
    let got, err = null;
    const t0 = performance.now();
    try { got = await box.callAsync('decide', { moves, config: {} }); } catch (e) { err = e; }
    const ms = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 20));
    clearInterval(tick);
    console.log(`  decide ${err ? `refused: ${String(err.message).slice(0, 120)}` : `answered ${got && got[moves[2].key]} with a ${got && got.pad && got.pad.length}-value pad`} in ${ms.toFixed(0)} ms; the seat's event loop was held ${worst.toFixed(0)} ms at most`);
    assert.ok(!trial.ok || worst < 100, `the trial passed the adapter and one decide answer held the seat's own thread ${worst.toFixed(0)} ms (revive of ${got && got.pad ? got.pad.length : '?'} values)`);
  } finally { box.end(); }
});
