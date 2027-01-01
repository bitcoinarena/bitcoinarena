// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #8447: SEATS that close a price round by themselves, over attested batches, and an objection that repeats the signed outcome.
// Nothing is re-signed by hand (wf1489-price-front-cutover-3903 does, which hid this): the seats sign what their own close builds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay, closeRound } from './lock-round-fixture.js';
import { WINNER, wait } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { resultFinality } from '../src/finality.js';
import { runId } from '../src/verdict.js';
import { buildObjectionBundle } from '../tools/objection-bundle.mjs';
import { checkObjectionAt } from '../tools/check-objection.mjs';
import { splitSignedResult, decodePlayerResult } from '../../arena-protocol/src/result.js';
import { decodeTranscript } from '../../arena-protocol/src/transcript.js';
import { decodeObjectionBundle } from '../../arena-protocol/src/objection.js';
import { CONSTANT_FRONT } from '../../arena-protocol/src/price-front-cutover.js';
import { priceReadingId, certifiedPriceSampleId, encodeCertifiedPriceSample, centsToTapeUnits } from '../../arena-protocol/src/price-sample.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const base = (d) => `http://127.0.0.1:${d.port}`;
const until = async (ok, ms = 30000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (ok()) return true; return ok(); };
const TICK = 10, CENTS = 8_300_000;
// The fixture's locks are stock contracts, and from protocol 40 a round locks to Arena locks: the regtest switch moves that point away
// (arena-lock.js). What is under test is the price front, which the lock's form does not touch.
process.env.ARENA_DONATION_NETWORK = 'regtest';
process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';

// THE COMMITTEE'S CERTIFIED SAMPLE OF TICK (batch kind 4): each seat's reading, and each seat's signature over that set
function certified(w) {
  const seats = w.nodes.map((d) => ({ key: d.round.pubkey, secret: d.round.identity.secret })).sort((x, y) => (toHex(x.key) < toHex(y.key) ? -1 : 1));
  const readings = seats.map((s) => ({ key: s.key, priceCents: CENTS, signature: schnorr.sign(priceReadingId({ roundId: w.rid, tick: TICK, priceCents: CENTS }), s.secret) }));
  const id = certifiedPriceSampleId(encodeCertifiedPriceSample({ roundId: w.rid, tick: TICK, readings }));
  return { samples: [[TICK, centsToTapeUnits(CENTS)]],
    attests: [[TICK, 4, CENTS, readings.map((r) => [r.key, r.priceCents, r.signature]), seats.map((s) => [s.key, schnorr.sign(id, s.secret)])]] };
}

test('#8447 seats close a price round over attested batches themselves: the objection that repeats the signed outcome is refused', async () => {
  // protocol 42: the 2.0 rule names the run (runIdAs, 40 and up) and the prices are certified ones
  const w = await lockRound({ endMs: testNow() + 600000, round: { protocolVersion: 42 } });
  try {
    for (const d of w.nodes) d.round.pricesRequired = () => true;
    skipTo(Number(w.c.committeeTimeMs) + 20);   // entry opens when the committee forms
    const honest = await lockAndPlay(w, WINNER, { priced: () => certified(w) });
    await closeRound(w, { window: false });
    assert.ok(await until(() => [w.a, w.b].every((d) => resultFinality(d.round, w.rid, honest.eid).state === 'PROVISIONALLY_FINAL')), 'the run was not signed at both seats');
    const signed = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, honest.eid).find((r) => toHex(r.nodePubkey) === toHex(w.a.round.pubkey)).bytes).body);
    // what the seats signed themselves: the constant front, though the run carries an attested sample
    for (const key of Object.keys(CONSTANT_FRONT)) assert.equal(signed[key], CONSTANT_FRONT[key], `the close signs the constant ${key}`);
    const b = await buildObjectionBundle({ base: base(w.b), roundId: w.rid, entryId: honest.eid, signedRunId: runId(signed),
      playerPubkey: signed.playerPubkey, claimed: { outcome: signed.outcome, score: signed.score }, protocolVersion: w.c.protocolVersion });
    const carried = decodeTranscript(decodeObjectionBundle(b.bundle).transcript);
    assert.equal(carried.batches.flatMap((x) => x.attests || []).length, 1, 'the bundle carries the attested sample');
    const stranger = await checkObjectionAt({ base: base(w.b), roundId: w.rid, entryId: honest.eid, bundle: b.bundle });
    const fair = await fetch(`${base(w.a)}/objection?round=${toHex(w.rid)}&entry=${toHex(honest.eid)}`, { method: 'POST', body: b.bundle });
    const fairText = (await fair.text()).trim();
    console.log('  FACTS:', JSON.stringify({ outcome: signed.outcome, score: signed.score, fair: [fair.status, fairText.slice(0, 200)], holds: stranger.holds, why: String(stranger.why).slice(0, 200) }));
    assert.equal(fair.status, 422, `the honest objection was taken: ${fair.status} ${fairText}`);
    assert.equal(fairText, 'the replay agrees with the signed result');
    assert.equal(stranger.holds, false);
    assert.equal(stranger.replayedRunId, toHex(runId(signed)), 'the replay does not name the run the seats signed (an auditor would object)');
    assert.deepEqual([w.a, w.b].map((d) => d.round.objected(w.rid, honest.eid)), [false, false], 'a refused objection was stored');
  } finally { await w.close(); }
});
