// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A REPLAY THAT FAILS FOR A REASON OF THE SEAT'S OWN MAKES NOBODY A WALK-AWAY (kanban #7199): a run with ticks is never FORFEIT for it, and while the
// seat has no level of its day round it signs nothing for a run without ticks either.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runWalkAway, factsOf, drivenTicks } from './walk-away-fixture.js';
import { NO_LEVEL_SAID, NO_CORE_RULE } from '../src/replay.js';

const FAILS = { 'no level': () => ({ ok: false, notReady: true, why: NO_LEVEL_SAID }), 'no core': () => ({ ok: false, why: NO_CORE_RULE }),
  'a crash': () => { throw new Error('the replay worker exited with 1 before answering'); } };
const run = async (what, fail, sends) => {
  let asked = 0;
  const r = await runWalkAway({ sends, prepare: (seats) => { for (const d of seats) d.verifier.pool.submit = async () => { asked++; return fail(); }; } });
  console.log(`  FACTS (${what}):`, factsOf(r));
  assert.ok(asked > 0, 'precondition: the replay was asked for');
  return r;
};
for (const [what, fail] of Object.entries(FAILS)) test(`${what}: a run with ticks is signed by nobody, never FORFEIT`, { timeout: 110000 }, async () => {
  const r = await run(`${what}, driven`, fail, [{ batch: drivenTicks(30) }, { mark: { tick: 30 } }]);
  assert.equal(r.answers.at(-1), 'receipt of 139 bytes', 'precondition: both seats receipt the mark');
  assert.deepEqual(r.results, [[], []]);
});
test('no level: a run without ticks is not decided yet', { timeout: 110000 }, async () => {
  const r = await run('no level, one mark', FAILS['no level'], [{ mark: {} }]);
  assert.deepEqual(r.results, [[], []]);
});
