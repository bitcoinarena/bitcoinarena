// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #1489 v1-refute-29 (#1517 recheck, #1706): the two halves of the fix, each held to its edge.
//   1. inputsFormOf puts a live run's inputs in one form: rows at ticks no replay steps are dropped, rows are put in
//      tick order, a row wider than its kind or a second row at one tick is refused by name.
//   2. A run's inputs are held to the run the seat stored (objection-check.js inputsDifferFromStored, #1952/#1990/#4746):
//      a seat whose stored ticks differ (here: one word of its store changed after it signed) refuses them by name and
//      replays nothing; a seat with the whole run replays them. Before #1952 the first seat replayed them (#1706).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { WINNER, wait, say } from './window-fixture.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { testNow } from './test-clock.js';
import { resultFinality } from '../src/finality.js';
import { runId } from '../src/verdict.js';
import { buildObjectionBundle } from '../tools/objection-bundle.mjs';
import { splitSignedResult, decodePlayerResult } from '../../arena-protocol/src/result.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { inputsFormOf, replayKeyOf } from '../src/objection-check.js';

test('wf1489 v1-refute-29 s1: inputsFormOf drops rows no replay applies, orders the rest, refuses wide and doubled rows', () => {
  const ticks = [10, 11, 12].map((tick) => ({ tick, words: [1, 2, 3, 4, 5] }));
  const honest = inputsFormOf({ ticks, liquidations: [[11, 7]], loads: [[10, 1, 2]], samples: [[12, 9]], tapes: [[10, 1, 2, 3]] });
  const padded = inputsFormOf({ ticks, liquidations: [[1e9, 1], [11, 7], [3, 1]], loads: [[10, 1, 2], [13, 1, 2, 3]], samples: [[2e9, 1], [12, 9]],
    tapes: [[3e9, 1, 1], [10, 1, 2, 3], [9, 4]] });
  assert.equal(replayKeyOf(padded, []), replayKeyOf(honest, []), 'rows outside ticks 10..12 changed the key');
  const shuffled = inputsFormOf({ ticks, liquidations: [[12, 1], [11, 7]] });
  assert.deepEqual(shuffled.liquidations, [[11, 7], [12, 1]]);
  assert.throws(() => inputsFormOf({ ticks, liquidations: [[11, 7, 0]] }), /liquidations row 0 carries 3 integers/);
  assert.throws(() => inputsFormOf({ ticks, samples: [[11]] }), /samples row 0 carries 1 integers/);
  assert.throws(() => inputsFormOf({ ticks, loads: [[11, 1, 2, 3, 4]] }), /loads row 0 carries 5 integers/);
  assert.throws(() => inputsFormOf({ ticks, liquidations: [[11, 7], [11, 8]] }), /a second one at tick 11/);
  assert.deepEqual(inputsFormOf({ ticks, loads: [[11, 1, 2], [12, 1, 2, 3]] }).loads, [[11, 1, 2], [12, 1, 2, 3]]);
});

const base = (d) => `http://127.0.0.1:${d.port}`;
const until = async (ok, ms = 30000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (ok()) return true; return ok(); };
const postObjection = (d, w, eid, body) => fetch(`${base(d)}/objection?round=${toHex(w.rid)}&entry=${toHex(eid)}`, { method: 'POST', body });
const ownResult = (d, w, eid) => decodePlayerResult(splitSignedResult(d.round.results(w.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey)).bytes).body);

test('wf1489 v1-refute-29 s1: inputs that differ from the run this seat stored are refused by name, before any replay (#1952, #1990)', async () => {
  const w = await lockRound({ endMs: testNow() + 4000 });
  try {
    const honest = await lockAndPlay(w, WINNER, { noMarks: true });
    for (const d of [w.a, w.b]) {
      await say(d.port, honest.late[0]);
      const rc = await say(d.port, honest.late[1]);
      assert.equal(rc.length, SIGNED_RECEIPT_BYTES);
    }
    await closeRound(w, { window: false });
    assert.ok(await until(() => [w.a, w.b].every((d) => resultFinality(d.round, w.rid, honest.eid).state === 'PROVISIONALLY_FINAL')), 'run not signed at both seats');
    const signed = ownResult(w.a, w, honest.eid);
    const b = await buildObjectionBundle({ base: base(w.b), roundId: w.rid, entryId: honest.eid, signedRunId: runId(signed),
      playerPubkey: signed.playerPubkey, claimed: { outcome: signed.outcome, score: signed.score } });
    // seat A's store loses the true run after it signed: one word of its last tick changed
    const last = w.a.round.db.prepare('SELECT tick, words FROM ticks WHERE round_id = ? AND entry_id = ? ORDER BY tick DESC LIMIT 1').get(w.rid, honest.eid);
    const words = new Int32Array(new Uint8Array(last.words).slice().buffer);
    words[0] += 1;
    w.a.round.db.prepare('UPDATE ticks SET words = ? WHERE round_id = ? AND entry_id = ? AND tick = ?').run(Buffer.from(words.buffer), w.rid, honest.eid, last.tick);
    const before = w.a.verifier.objectionReplayCount;
    const r = await postObjection(w.a, w, honest.eid, b.bundle);
    const text = (await r.text()).trim();
    const replays = w.a.verifier.objectionReplayCount - before;
    console.log('  FACTS:', JSON.stringify({ status: r.status, text, replays }));
    assert.equal(r.status, 422);
    assert.match(text, /^that transcript's ticks are not the ones this seat stored for that entry/, 'the inputs were not held to the stored run');
    assert.equal(replays, 0, 'a bundle that differs from the stored run costs no replay');
    // the other seat's store is whole: the same bundle is replayed there and answered on its evidence
    const atB = await postObjection(w.b, w, honest.eid, b.bundle);
    assert.equal(atB.status, 422);
    assert.equal((await atB.text()).trim(), 'the replay agrees with the signed result');
  } finally { await w.close(); }
});
