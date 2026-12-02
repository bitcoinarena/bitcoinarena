// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3903 (found by #3901 on the 2.0 devnet, price feed on as on the live seats): a price round's signed result carries the front its run ended
// on (§13 front_*). The objection check built the replayed and the claimed run without it, so they never equalled the signed run: an honest bundle,
// claiming exactly the signed outcome and score, HELD against an honest committee, and every auditor (which replays through the same check) objected
// instead of AUDITing. On the 2-of-2 fixture both seats here sign the honest result in its front form, as a seat with the feed signs a price round.
// kanban #3903 in the #4030 form (ruling #4066 comment 12493): judged by the fixed check only at or above the 1.9.31 cut-over census height;
// a round below it is judged as on 1.9.30 (measured there: the honest objection 201 "objected" against the constant front SIM/FLAT/0/0).
// The honest bundle must be refused "the replay agrees with the signed result", and a stranger's check must name the signed run as the replay's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { WINNER, wait } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { resultFinality } from '../src/finality.js';
import { runId } from '../src/verdict.js';
import { buildObjectionBundle } from '../tools/objection-bundle.mjs';
import { checkObjectionAt } from '../tools/check-objection.mjs';
import { splitSignedResult, decodePlayerResult, encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { frontOfRun } from '../../arena-protocol/src/round-result.js';
import { usePriceFrontTableForTest, priceFrontJudged, priceFrontCheckHeight, PRICE_FRONT_CHECK_HEIGHT, CONSTANT_FRONT } from '../../arena-protocol/src/price-front-cutover.js';
import { runIdAsWritten as runIdAs } from '../src/verdict.js';
import { NETWORK_ID_REGTEST, NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const base = (d) => `http://127.0.0.1:${d.port}`;
const until = async (ok, ms = 30000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (ok()) return true; return ok(); };
const postObjection = (d, w, eid, body) => fetch(`${base(d)}/objection?round=${toHex(w.rid)}&entry=${toHex(eid)}`, { method: 'POST', body });
const ownResult = (d, w, eid) => decodePlayerResult(splitSignedResult(d.round.results(w.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey)).bytes).body);

async function scenario(t, below) {
  usePriceFrontTableForTest(below ? { regtest: 2 ** 31, testnet4: null, mainnet: null } : null);
  const w = await lockRound({ endMs: testNow() + 4000 });
  try {
    const honest = await lockAndPlay(w, WINNER);
    await closeRound(w, { window: false });
    assert.ok(await until(() => [w.a, w.b].every((d) => resultFinality(d.round, w.rid, honest.eid).state === 'PROVISIONALLY_FINAL')), 'the run was not signed at both seats');
    // EACH SEAT SIGNS THE SAME RUN IN ITS FRONT FORM, the front read off the run's own canonical transcript (verdict.js resultFrom priceRound)
    const truth = ownResult(w.a, w, honest.eid);
    const front = frontOfRun(w.a.round.canonicalTranscript(w.rid, honest.eid).batches || []);
    for (const d of [w.a, w.b]) d.round.db.prepare('DELETE FROM results WHERE round_id = ? AND entry_id = ?').run(w.rid, honest.eid);
    for (const s of [w.a, w.b]) {
      const r = { ...truth, ...front, nodePubkey: s.round.pubkey };
      const bytes = joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), s.round.identity.secret));
      for (const d of [w.a, w.b]) d.round.putResult(w.rid, honest.eid, s.round.pubkey, resultId(r), bytes);
    }
    const signed = ownResult(w.a, w, honest.eid);
    assert.notEqual(toHex(runId(signed)), toHex(runId(truth)), 'the front form is another run id than the plain one');
    const b = await buildObjectionBundle({ base: base(w.b), roundId: w.rid, entryId: honest.eid, signedRunId: runId(signed),
      playerPubkey: signed.playerPubkey, claimed: { outcome: signed.outcome, score: signed.score } });
    const fair = await postObjection(w.a, w, honest.eid, b.bundle);
    const fairText = (await fair.text()).trim();
    const stranger = await checkObjectionAt({ base: base(w.b), roundId: w.rid, entryId: honest.eid, bundle: b.bundle });
    console.log('  FACTS:', JSON.stringify({ honest: [fair.status, fairText.slice(0, 160)], signedRun: toHex(runId(signed)).slice(0, 16),
      strangerHolds: stranger.holds, strangerReplayed: stranger.replayedRunId && stranger.replayedRunId.slice(0, 16), front }));
    if (below) {
      // BELOW THE CUT-OVER: exactly as on 1.9.30 - the honest objection is taken and the replay names the plain run
      assert.equal(fair.status, 201, `below the cut-over the check changed: ${fair.status} ${fairText}`);
      assert.equal(stranger.holds, true);
      assert.equal(stranger.replayedRunId, toHex(runId(truth)));
      return;
    }
    assert.equal(fair.status, 422, `the honest objection was taken: ${fair.status} ${fairText}`);
    assert.equal(fairText, 'the replay agrees with the signed result');
    assert.equal(stranger.holds, false);
    assert.equal(stranger.replayedRunId, toHex(runId(signed)), 'the replay does not name the run the seats signed (an auditor would object)');
    assert.deepEqual([w.a, w.b].map((d) => d.round.objected(w.rid, honest.eid)), [false, false], 'a refused objection was stored');
  } finally { usePriceFrontTableForTest(null); await w.close(); }
}

test('#3903 at or above the cut-over (regtest 0): the honest objection to a price round signed with the constant front is refused, the replay names the signed run', async (t) => { await scenario(t, false); });
test('#3903 below the cut-over: a price-round objection is judged as on 1.9.30', async (t) => { await scenario(t, true); });
test('#3903 the cut-over: one height per network, null until the release sets it; the constant front; runIdAs only when judged', () => {
  assert.equal(PRICE_FRONT_CHECK_HEIGHT.regtest, 0);
  assert.equal(priceFrontCheckHeight(NETWORK_ID_TESTNET4), PRICE_FRONT_CHECK_HEIGHT.testnet4 ?? null);
  assert.deepEqual({ ...CONSTANT_FRONT }, frontOfRun([]), 'the constant is what a seat signs for a transcript without batches');
  const c = (h, net = NETWORK_ID_REGTEST) => ({ networkId: net, censusHeight: h });
  usePriceFrontTableForTest({ regtest: 1000, testnet4: 170000, mainnet: null });
  try {
    assert.equal(priceFrontJudged(c(999)), false); assert.equal(priceFrontJudged(c(1000)), true);
    assert.equal(priceFrontJudged(c(169999, NETWORK_ID_TESTNET4)), false); assert.equal(priceFrontJudged(c(170000, NETWORK_ID_TESTNET4)), true);
    assert.equal(priceFrontJudged(c(10 ** 9, new Uint8Array(32).fill(7))), false, 'mainnet not set: as on 1.9.30');
  } finally { usePriceFrontTableForTest(null); }
  const r = { roundId: new Uint8Array(32).fill(1), playerPubkey: new Uint8Array(32).fill(2), outcome: 'DELIVERED', score: 5, transcriptHash: new Uint8Array(32).fill(3), simCoreHash: new Uint8Array(32).fill(4) };
  const fronted = runId({ ...r, ...CONSTANT_FRONT });
  assert.equal(toHex(runIdAs(r, fronted, true)), toHex(fronted));
  assert.equal(toHex(runIdAs(r, fronted, false)), toHex(runId(r)), 'below: the plain id');
  assert.equal(toHex(runIdAs(r, runId(r), true)), toHex(runId(r)), 'a round signed plain stays plain');
});
