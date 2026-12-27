// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5138: A RE-CHECK PLAYS EACH PASS IN A SANDBOX OF ITS OWN.
//
// A re-check (an objection's, an audit's) replays the run twice since #4692: once asking nothing, for the result, once asking the marks.
// Both passes ran in one sandbox call, so a core that counts its runs in module state saw 1 at the close and 2 in the re-check's marked
// pass: an honest player's marks, made on a fresh instance, failed at the first checkpoint. Each pass is now a call of its own.
//
// kanban #7737: A REPLAY WORKER STARTS ONE CORE THREAD PER PASS. It started one more only to read the core's description. The thread that
// loaded the core now runs the first pass, and that pass must still find the core as a thread started for it alone does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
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

/** A core of one file, written beside the counter and named by its own hash. */
function coreOf(name, src) {
  const at = join(dir, `${name}.mjs`);
  writeFileSync(at, src);
  return { name, hash: createHash('sha256').update(src).digest('hex'), url: pathToFileURL(at).href, config: {}, runTicks: TICKS };
}

// every thread of the child, the replay worker too, reports each core thread it asks its supervisor for
const COUNT_STARTS = `data:text/javascript,${encodeURIComponent(`import { Worker } from 'node:worker_threads';
import { writeSync } from 'node:fs';
const post = Worker.prototype.postMessage;
Worker.prototype.postMessage = function (m, ...rest) { if (m && m.type === 'spawn') writeSync(2, 'CORE THREAD STARTED\\n'); return post.call(this, m, ...rest); };`)}`;

test('#7737 a replay worker starts one core thread for a replay, and one more only for the marks asked', async () => {
  const core = { name: 'run counter', hash, url: pathToFileURL(file).href, config: {}, runTicks: TICKS };
  const script = join(dir, 'one-replay.mjs');
  const startsOf = async (options) => {
    writeFileSync(script, `import { replayInWorker } from ${JSON.stringify(new URL('../src/replay.js', import.meta.url).href)};
      const ticks = Array.from({ length: ${TICKS} }, (_, i) => ({ tick: i, words: [i % 3, 0, 0, 0, 0] }));
      console.log(JSON.stringify(await replayInWorker({ ticks }, { joinTick: 0 }, ${JSON.stringify({ core, seedWord: 7, ...options })})));`);
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', COUNT_STARTS, script], { timeout: 60000 });
    const got = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(got.ok, true, got.why);
    return { starts: stderr.split('CORE THREAD STARTED').length - 1, stateHash: got.stateHash };
  };
  const { stateHash } = replay(transcript, entry, { core, seedWord: 7 });
  assert.deepEqual(await startsOf({}), { starts: 1, stateHash });
  assert.deepEqual(await startsOf({ hashTicks: [20] }), { starts: 2, stateHash });
});

test('#7737 a replay worker\'s run finds nothing an earlier ask or run left in the core', async () => {
  // the score is how often the core was asked anything since it loaded: 1 on a thread started for this run
  const asks = coreOf('ask-counter', `let asks = 0;
const parse = JSON.parse;
JSON.parse = (s) => { asks++; return parse(s); };
export const CORE = { name: 'ask counter', RUN_TICKS: ${TICKS}, start: () => ({}), eventsOf: () => ({ count: {}, before() {} }), step() {},
  stateHash: () => String(asks).padStart(64, '0'), result: () => ({ outcome: 'DELIVERED', score: asks, heat: 0 }) };
`);
  const fresh = replay(transcript, entry, { core: asks, seedWord: 7 });
  assert.equal(fresh.score, 1, fresh.why);
  assert.deepEqual(await replayInWorker(transcript, entry, { core: asks, seedWord: 7 }), fresh);

  const core = { name: 'run counter', hash, url: pathToFileURL(file).href, config: {}, runTicks: TICKS };
  const recheck = await replayInWorker(transcript, entry, { core, seedWord: 7, marks: await played() });
  assert.deepEqual({ ok: recheck.ok, checked: recheck.checked, agrees: recheck.agrees }, { ok: true, checked: TICKS / EVERY, agrees: true });
});

test('#7737 a replay worker refuses a core that does not load, or describes no game, in the same words as before', async () => {
  const whole = (extra) => `export const CORE = { name: 'x', RUN_TICKS: ${TICKS}, start: () => ({}), eventsOf: () => ({ count: {}, before() {} }), step() {},
  stateHash: () => '00', result: () => ({ outcome: 'DELIVERED', score: 1, heat: 0 }), ${extra} };\n`;
  const NOT_LOADED = 'that run\'s core is not run outside its sandbox, and it does not load in one: ';
  const good = coreOf('good', whole(''));
  assert.equal((await replayInWorker(transcript, entry, { core: good, seedWord: 7 })).ok, true);
  for (const [core, why] of [
    [coreOf('throws', `${whole('')}throw new Error('no start');\n`), `${NOT_LOADED}the core failed while loading: no start`],
    [coreOf('hides', whole('get RUN_TICKS() { throw new Error(\'not told\'); }')), `${NOT_LOADED}the core failed in meta: not told`],
    [coreOf('startless', whole('start: null')), NO_CORE_RULE],
    [{ ...good, hash: 'ab'.repeat(32) }, `${NOT_LOADED}core abababababababab: its file hashes to ${good.hash.slice(0, 16)}, not abababababababab`],
  ]) assert.deepEqual(await replayInWorker(transcript, entry, { core, seedWord: 7 }), { ok: false, why }, core.name);
});

test('#7737 a replay worker runs no code of the core between its load and the run', async () => {
  const spoken = coreOf('spoken', `let spoken = 0;
Object.prototype.toJSON = function () { if (Object.hasOwn(this, 'runTicksFits')) spoken++; return this; };
export const CORE = { name: 'spoken', RUN_TICKS: ${TICKS}, start: () => ({}), eventsOf: () => ({ count: {}, before() {} }), step() {},
  stateHash: () => String(spoken).padStart(64, '0'), result: () => ({ outcome: 'DELIVERED', score: spoken, heat: 0 }) };
`);
  const got = await replayInWorker(transcript, entry, { core: spoken, seedWord: 7 });
  assert.equal(got.score, 0, got.why);
});
