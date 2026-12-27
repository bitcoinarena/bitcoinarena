// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PACKAGE'S TRIAL ASKED AGAIN (kanban #7568): the whole trial has one wall-clock limit, so on a busy machine its last fresh load may have
// 150 ms left, and the refusal "did not stop within N ms (loading)" says nothing of the package. A seat asks a core again after such a refusal
// (PASSING in plugins.js, and what the trial itself marks as out of time); so does a test that expects a package to pass. Every other refusal is the answer at once.
import { readFileSync } from 'node:fs';
import { trialThreadsLingering } from '../src/plugin-trial.js';

// the seat's own rule, read where it stands: a copy here would drift from it
const PASSING = new RegExp(readFileSync(new URL('../src/plugins.js', import.meta.url), 'utf8').match(/^const PASSING = \/(.+)\/;$/m)[1]);
const TRIES = 20;   // each a fresh chance: with six endless loops on the test's two cores the second passed, with twelve the third to seventeenth

/** `ask()` gives { ok, why, retry, outOfTime }, or a promise of it: asked until it is ok or refused for a reason of its own, at most TRIES times. The last answer. */
export async function askedAgain(ask) {
  for (let asked = 1; ; asked++) {
    const r = await ask();
    const passing = !r.ok && (r.retry === true || r.outOfTime === true || PASSING.test(String(r.why)));
    if (asked > 1 || passing) console.log(`  asked ${asked} of at most ${TRIES} times: ${r.ok ? 'ok' : r.why}`);
    if (!passing || asked === TRIES) return r;
    // the trial before is still ending its thread: a trial started now is refused for that alone
    for (let turn = 0; turn < 100 && trialThreadsLingering() > 0; turn++) await new Promise((ok) => setTimeout(ok, 20));
  }
}

/** The same for a seat's start: `start()` is loadInstalled's promise, asked until it refuses no version for time only (`late`). The last answer. */
export const startedAgain = (start) => askedAgain(async () => {
  const got = await start(), no = got.refused.find((r) => r.late) || got.refused[0];
  return { ...got, ok: !no, why: no?.why, outOfTime: no?.late };
});
