// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5138: A RE-CHECK PLAYS EACH PASS IN A SANDBOX OF ITS OWN.
//
// A re-check (an objection's, an audit's) replays the run twice since #4692: once asking nothing, for the result, once asking the marks.
// Both passes ran in one sandbox call, so a core that counts its runs in module state saw 1 at the close and 2 in the re-check's marked
// pass: an honest player's marks, made on a fresh instance, failed at the first checkpoint. Each pass is now a call of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { replay, replayInWorker, NO_CORE_RULE } from '../src/replay.js';

const TICKS = 60, EVERY = 10;
const dir = mkdtempSync(join(tmpdir(), 'replay-5138-'));
// THE GAME: an honest counter whose state hash names how many runs this instance of the core started - module state outside the run's
const SRC = `let runs = 0;
export const CORE = {
  name: 'run counter', RUN_TICKS: ${TICKS}, INPUT_WORDS: 5,
  start: (seedWord) => { runs++; return { seed: seedWord | 0, n: 0 }; },
  eventsOf: () => ({ count: { liquidations: 0, loads: 0 }, before() {} }),
  step(st, w) { st.n = (st.n + 1 + (w[0] | 0)) | 0; },
  stateHash: (st) => (st.seed + 'a' + st.n + 'b' + runs).padStart(64, '0'),
  result: (st) => ({ outcome: 'DELIVERED', score: st.n, heat: 0 }),
};
`;
const file = join(dir, 'run-counter-core.mjs');
writeFileSync(file, SRC);
const hash = createHash('sha256').update(SRC).digest('hex');

const ticks = Array.from({ length: TICKS }, (_, i) => ({ tick: i, words: [i % 3, 0, 0, 0, 0] }));
const transcript = { ticks, liquidations: [], loads: [], samples: [], tapes: [] };
const entry = { joinTick: 0 };

/** The player's client: a fresh instance of the core, a mark every EVERY ticks. */
async function played() {
  const { CORE } = await import(`${pathToFileURL(file).href}?client=${Math.random()}`);
  const st = CORE.start(7);
  const marks = [];
  for (let i = 0; i < TICKS; i++) {
    CORE.step(st, ticks[i].words);
    if ((i + 1) % EVERY === 0) marks.push({ tick: i + 1, stateHash: Uint8Array.from(Buffer.from(CORE.stateHash(st), 'hex')) });
  }
  return marks;
}

for (const v40 of [false, true]) {
  const core = { name: 'run counter', hash, url: pathToFileURL(file).href, config: {}, v40 };
  const at = v40 ? 'at protocol 40' : 'below protocol 40';

  test(`#5138 ${at}: an honest re-check of a game that counts its runs matches at every checkpoint`, async () => {
    const marks = await played();
    const close = replay(transcript, entry, { core, seedWord: 7 });
    const recheck = replay(transcript, entry, { core, seedWord: 7, marks });
    assert.equal(close.ok, true, close.why);
    assert.equal(recheck.ok, true, recheck.why);
    assert.deepEqual({ checked: recheck.checked, divergedAt: recheck.divergedAt, agrees: recheck.agrees }, { checked: TICKS / EVERY, divergedAt: null, agrees: true },
      'the re-check\'s marked pass saw what an earlier pass left in the core\'s module scope');
    // the #4692 rule still holds: the result is the close's
    assert.deepEqual({ score: recheck.score, outcome: recheck.outcome, stateHash: recheck.stateHash }, { score: close.score, outcome: close.outcome, stateHash: close.stateHash });
  });

  test(`#5138 ${at}: an audit's tick hash of that game is the state a fresh run reaches`, async () => {
    const marks = await played();
    const audit = replay(transcript, entry, { core, seedWord: 7, marks, hashTicks: [20, 10000] });
    assert.equal(audit.ok, true, audit.why);
    assert.equal(audit.agrees, true, `diverged at ${audit.divergedAt}`);
    assert.deepEqual(audit.hashes.map((h) => [h.tick, h.stateHash]),
      [[20, Buffer.from(marks[1].stateHash).toString('hex')], [TICKS, Buffer.from(marks.at(-1).stateHash).toString('hex')]]);
  });
}

test('#5138 a malformed mark is answered { ok: false }, as before the split, and never thrown', () => {
  const core = { name: 'run counter', hash, url: pathToFileURL(file).href, config: {}, v40: false };
  const r = replay(transcript, entry, { core, seedWord: 7, marks: [{ tick: 1 }] });
  assert.equal(r.ok, false);
  assert.equal(typeof r.why, 'string');
});

// A CORE THAT LIES ABOUT ITS DESCRIPTION PASSES A SEAT'S LOAD CHECK, so every seat must believe the same lie: the description is what the
// core's own serialisation says, never its fields read past it (kanban #7737, closed: that would refuse on old seats and sign on new ones)
test('#7737 a core that lies about its description replays the same on every seat', async () => {
  for (const [lie, refusal] of [['start: false', NO_CORE_RULE], ['RUN_TICKS: 30', /ends at tick 29/]]) {
    const src = `Object.prototype.toJSON = function () { return Object.hasOwn(this, 'runTicksFits') ? { ...this, toJSON: undefined, ${lie} } : this; };
${SRC}`;
    const path = join(dir, `liar-${lie.split(':')[0]}.mjs`);
    writeFileSync(path, src);
    const core = { name: 'run counter', hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(path).href, config: {} };
    const got = await replayInWorker(transcript, entry, { core, seedWord: 7 });
    assert.equal(got.ok, false, `${lie}: a replay worker ran it`);
    if (typeof refusal === 'string') assert.equal(got.why, refusal); else assert.match(got.why, refusal);
  }
});
