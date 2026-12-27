// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HELPER THAT ASKS A PACKAGE'S TRIAL AGAIN (asked-again.js, kanban #7739): what time alone cut off is asked again, and nothing else is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askedAgain, startedAgain } from './asked-again.js';
import { installPackage, loadInstalled, packageOf, verifyPackage } from '../src/plugin-package.js';
import { verifyEd25519 } from '../src/ed25519.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ROCK_PAPER_SCISSORS as RPS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';

const PASSED = { ok: true, cases: 9 };
const CUT = { ok: false, outOfTime: true, cases: 3, why: 'the trial did not finish within 1500 ms' };   // plugin-trial.js's own answer
const LINT = { ok: false, cases: 3, why: 'it answers {} for a move' };
/** Gives `answers` in turn, the last one for good; `asks()` how often it was asked. */
const inTurn = (...answers) => { let n = 0; return { next: () => answers[Math.min(n++, answers.length - 1)], asks: () => n }; };

for (const [what, no] of Object.entries({
  'retry': { ok: false, retry: true, why: 'an earlier trial is still ending' },
  'outOfTime': CUT,
  'a word of PASSING alone': { ok: false, why: 'it does not load: the core did not stop within 150 ms (loading)' },
})) {
  test(`asked again after ${what}, also where the answer is a promise`, async () => {
    const plain = inTurn(no, no, PASSED), late = inTurn(no, PASSED);
    assert.equal(await askedAgain(plain.next), PASSED); assert.equal(plain.asks(), 3);
    assert.equal(await askedAgain(async () => late.next()), PASSED); assert.equal(late.asks(), 2);
  });
}

test('a refusal of the package\'s own is the answer at once, also after one for time', async () => {
  const own = inTurn(LINT, PASSED), after = inTurn(CUT, LINT, PASSED);
  assert.equal(await askedAgain(own.next), LINT); assert.equal(own.asks(), 1);
  assert.equal(await askedAgain(after.next), LINT); assert.equal(after.asks(), 2);
});

test('a start asks again for the game cut off by time, also where another game was refused for good before it', async () => {
  const own = { why: LINT.why }, game = {};
  const start = inTurn({ registrations: [], refused: [own, { why: CUT.why, late: true }] }, { registrations: [game], refused: [own] });
  const got = await startedAgain(async () => start.next());
  assert.equal(start.asks(), 2); assert.deepEqual(got.registrations, [game]); assert.deepEqual(got.refused, [own]); assert.equal(got.ok, false);
});

test('a trial that never ends in time is refused after the 20th try', async () => {
  const never = inTurn(CUT);
  assert.equal(await askedAgain(never.next), CUT); assert.equal(never.asks(), 20);
});

test('the seat\'s own answers: verifyPackage names a cut-off trial outOfTime, a start names it late', async () => {
  const id = toHex(RPS.gameId), pkg = packageOf(RPS), dir = mkdtempSync(join(tmpdir(), 'asked-again-'));
  installPackage(dir, pkg, id);
  const check = (t) => askedAgain(() => verifyPackage(pkg, { verify: verifyEd25519, want: id, trial: t.next }));
  const start = (t) => startedAgain(() => loadInstalled(dir, { verify: verifyEd25519, trial: t.next }));
  const refused = inTurn(LINT, PASSED), own = await check(refused);
  assert.equal(own.ok, false); assert.match(own.why, /it answers/); assert.equal(refused.asks(), 1);
  const cut = inTurn(CUT, PASSED);
  assert.equal((await check(cut)).ok, true); assert.equal(cut.asks(), 2);
  const wrong = inTurn(LINT, PASSED), off = await start(wrong);
  assert.equal(off.registrations.length, 0); assert.match(off.refused[0].why, /it answers/); assert.equal(wrong.asks(), 1);
  const late = inTurn(CUT, PASSED), on = await start(late);
  assert.deepEqual(on.refused, []); assert.equal(on.registrations.length, 1); assert.equal(late.asks(), 2);
});
