// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5219, #5363: A RUN IS NOT VOIDED BECAUSE A SEAT'S LEVEL SEED CAME LATE. An entry short of its threshold is VOID at the round's end + 1205 s
// (finality.js). A seat whose core answers again well before that has to have its seed, and sign, before that. The round is a real one of seven seats
// (no-quorum-fixture.js); the holder's replays ask a real LevelSeeds first, as a day round's do, on the round's clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as levelSeed from '../src/level-seed.js';
import { NO_LEVEL_SAID } from '../src/replay.js';
import { NO_RUN } from '../src/finality.js';
import { testNow, skipTo } from './test-clock.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { splitSignedResult, decodePlayerResult } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, rerunResultId, joinSignedRerun, decodeRerunResult, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { seven, win, stateOf, until, signRun, withoutResults } from './no-quorum-fixture.js';

const { LevelSeeds } = levelSeed;
const urgency = (...a) => (levelSeed.seedUrgency ? levelSeed.seedUrgency(...a) : { closed: true });
const core = (n) => ({ name: 'c', sourceHash: `core${n}`, config: {} });
const ask = (seeds, n, over) => seeds.ask({ roundHex: n.toString(16).padStart(64, '0'), core: core(n), config: {}, candles: [], candlesHash: 'h', ...over });
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise((go) => { setImmediate(go); }); };
const store = () => { const m = new Map(); return { seedKept: (r, s) => m.get(r + s) || null, keepSeed: (r, s, v) => m.set(r + s, v) }; };

test('#5219 a core that answers again 585 s before an entry would be VOID: the seat signs in time, the run and score it signs with the seed from the start', { timeout: 115000 }, async () => {
  const w = await seven();
  try {
    signRun(w, 'agrees', () => ({}));
    const { round, verifier } = w.holder;
    const eid0 = w.runs.dissents.eid;
    const fromTheStart = decodePlayerResult(splitSignedResult(round.results(w.rid, eid0).find((r) => toHex(r.nodePubkey) === toHex(round.pubkey)).bytes).body);
    const endMs = win(w).ownFinalAfterMs - 3 * 600000 - 5000;
    let clock = null, up = false, tries = 0;
    const seeds = new LevelSeeds({ store: store(), now: () => clock ?? testNow(), log: () => {},
      sandboxOf: () => ({ meta: {}, callAsync: async () => { tries++; if (!up) throw new Error('the core process could not be reached'); return { seed: 7 }; } }) });
    const asked = () => ask(seeds, 1, urgency(round, w.rid, { endMs, now: clock ?? testNow() }));
    const pool = verifier.pool, submit = pool.submit.bind(pool);
    pool.submit = async (job) => (!job.key.includes(toHex(eid0)) || asked().ready ? submit(job) : { ok: false, notReady: true, why: NO_LEVEL_SAID });
    const { eid, back } = withoutResults(w, 'dissents');
    back();
    assert.equal(round.hasResult(w.rid, eid, round.pubkey), false);
    // THE OUTAGE: no answer from its core from before the round's end to the end + 620 s, asked every 2 s as retryClose does
    let last = 0;
    for (clock = endMs - 626000; clock <= endMs + 620000; clock += 2000) { const n = tries; asked(); await settled(); if (tries > n) last = clock; }
    up = true;
    let ready = null;
    for (; clock <= endMs + 1300000 && ready === null; clock += 2000) { if (asked().ready) ready = clock; await settled(); }
    console.log('  FACTS:', JSON.stringify({ tries, lastFailAtS: (last - endMs) / 1000, coreUpAtS: 620, seedAtS: ready === null ? null : (ready - endMs) / 1000, voidAtS: 1205 }));
    // the round's own clock now follows: what the seat has at the window's end is what counts (four other seats signed, two are without a level too)
    clock = null;
    const at = Math.min(ready ?? Infinity, win(w).rerunDeadlineMs ?? endMs + 1205000);
    const kept = seeds.ask.bind(seeds);
    seeds.ask = (o) => (testNow() >= (ready ?? Infinity) ? kept(o) : { ready: false, why: levelSeed.NOT_READY_SAID });
    skipTo(Math.max(testNow() + 1, endMs + 630000));
    const like = (secret) => { const x = { contradictedRunId: NO_RUN, signedAtMs: BigInt(testNow()), result: { ...fromTheStart, nodePubkey: schnorr.getPublicKey(secret) } };
      round.putRerun(w.rid, eid, x.result.nodePubkey, joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), secret))); };
    for (const secret of w.others.slice(0, 4)) like(secret);
    assert.equal(stateOf(w, eid).state, 'SUSPENDED');
    skipTo(at + 50);
    const mine = () => round.reruns(w.rid, eid).find((r) => toHex(r.signerNodePubkey) === toHex(round.pubkey));
    await until(() => mine() || round.noQuorum(eid), 20000);
    const got = stateOf(w, eid);
    console.log('  FACTS:', JSON.stringify({ state: got.state, noQuorum: round.noQuorum(eid)?.outcome ?? null, agreed: got.rerun?.agreed }));
    assert.equal(got.state, 'PROVISIONALLY_FINAL', got.why);
    const signed = decodeRerunResult(splitSignedRerun(mine().bytes).body).result;
    assert.deepEqual([signed.outcome, signed.score, toHex(signed.transcriptHash)], [fromTheStart.outcome, fromTheStart.score, toHex(fromTheStart.transcriptHash)]);
  } finally { await w.close(); }
});

test('#5219 a closed round that still owes a signature is derived before the open ones and gets a place in a full queue; one that owes none stays last', async () => {
  const order = [];
  let free; const gate = new Promise((go) => { free = go; });
  const seeds = new LevelSeeds({ store: store(), log: () => {}, sandboxOf: (c) => ({ meta: {}, callAsync: async () => { order.push(c.sourceHash); await gate; return { seed: 1 }; } }) });
  for (let n = 1; n <= 34; n++) { ask(seeds, n, { closesAt: Date.now() + 1e6 + n }); if (n === 2) await settled(); }
  ask(seeds, 90, { closed: true, closesAt: 1 });
  ask(seeds, 91, { closed: true, owed: true, closesAt: 2 });
  assert.equal(seeds.queue.size, 32);
  free(); await settled(); await settled();
  assert.equal(order[2], 'core91');
  assert.ok(!order.includes('core90'), 'the queue was full of open rounds');
});

test('#5219 a round owes a signature from its close until this seat signed every run', { timeout: 110000 }, async () => {
  const w = await seven();
  try {
    const { round } = w.holder, endMs = win(w).ownFinalAfterMs - 1805000;
    assert.deepEqual(levelSeed.seedUrgency(round, w.rid, { endMs, now: endMs - 1 }), { closed: false, owed: false, closesAt: endMs });
    assert.equal(levelSeed.seedUrgency(round, w.rid, { endMs, now: endMs }).owed, false, 'every run is signed');
    w.holder.verifier.pool.submit = async () => ({ ok: false, notReady: true, why: NO_LEVEL_SAID });
    withoutResults(w, 'dissents');
    assert.equal(levelSeed.seedUrgency(round, w.rid, { endMs, now: endMs }).owed, true);
  } finally { await w.close(); }
});
