// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLOSED ROUND LEAVES THE CLOSE PASS (kanban #6022, #5976; measured on a live seat: 8 FORFEIT rounds closed 23 h to 2.3 days earlier,
// the close logic run again for each of them every minute). §13C rules such an entry VOID by the clock, and a seat that looks after the
// re-run window's grace writes nothing: the watch read it as a run still short of its posting and ran the whole close logic on every pass.
// Its peers are still asked for their re-runs on every pass, so a seat that could not reach one takes its agreed re-run later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality, NO_RUN } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, contractFor, presentDay, say, opts, wait } from './window-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, rerunResultId, joinSignedRerun } from '../../arena-protocol/src/rerun.js';
import { NO_QUORUM_RERUN_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const DAY_MS = 86400000;
const lines = [];
const asked = [];
const log = console.log;
console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
const realFetch = globalThis.fetch;
const answers = new Map();   // URL prefix -> the answer given in the peer's place
globalThis.fetch = (url, o) => {
  asked.push(String(url));
  const stand = [...answers].find(([prefix]) => String(url).startsWith(prefix));
  return stand ? Promise.resolve(stand[1]()) : realFetch(url, o);
};
const unreachable = () => new Response('', { status: 503 });

const until = async (ok, ms = 20000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(50)) if (ok()) return true; return ok(); };

/**
 * A walk-away FORFEIT that two seats signed and seat A never saw published, seat A reopened days later: the start picks the
 * round up and closes it, and the seat reads §13C's VOID that it never writes.
 */
async function forfeitReopened(t) {
  const dbA = openStore(':memory:');
  const dbB = openStore(':memory:');
  const mk = (db, port = 0, more = {}) => serve(db, { plugins: HOSTED, port, ...opts, finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500 }, ...more });
  const w = { a: null, b: null };
  t.after(async () => { answers.clear(); for (const d of [w.a, w.b]) if (d) await d.close().catch(() => {}); });
  w.a = await mk(dbA);
  w.b = await mk(dbB);
  const aPort = w.a.port;
  const bPort = w.b.port;
  answers.set(`http://127.0.0.1:${bPort}/postings`, unreachable);   // seat B's posting never reaches seat A: one of the two, so never published
  const wire = () => {
    for (const [d, port] of [[w.a, bPort], [w.b, aPort]]) {
      if (!d) continue;
      const there = [`http://127.0.0.1:${port}`];
      d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
    }
  };
  wire();
  const c = presentDay({ ...contractFor([w.a.round.pubkey, w.b.round.pubkey], BigInt(WINDOW_MS), ['http://127.0.0.1:1']),
    stakeMsat: 0n, federationId: new Uint8Array(32), protocolVersion: NO_QUORUM_RERUN_VERSION }, testNow() + 2000);
  const rid = roundId(c);
  const entry = { roundId: rid, playerPubkey: schnorr.getPublicKey(rand(32)), sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
    stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
    vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    claimKeyAttestationRef: new Uint8Array(32) };
  const eid = entryId(entry);
  for (const d of [w.a, w.b]) {
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
    assumeAssigned(d.round, rid, c.nodes);
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
  }
  await wait(Number(roundEndMs(c)) - testNow() + 100);
  for (const d of [w.a, w.b]) await say(d.port, `close ${toHex(rid)}`);
  for (const d of [w.a, w.b]) await d.stakes();
  assert.ok(await until(() => w.a.round.results(rid, eid).length === 2), 'both seats signed the walk-away');
  const seatB = w.b.round.identity;
  await w.a.close();
  skipTo(Number(roundEndMs(c)) + 3 * DAY_MS);
  const key = toHex(rid);
  const picked = () => lines.filter((l) => l.startsWith(`[close] ${key.slice(0, 16)} closed with`)).length;
  const openA = async () => {
    const had = picked();
    // the peers from the start: its walk closes the round before any later wiring
    w.a = await mk(dbA, aPort, { peers: [`http://127.0.0.1:${bPort}`] });
    wire();
    assert.ok(await until(() => picked() > had), 'the start picked the round up');
    await w.a.stakes();
  };
  await openA();
  return { c, rid, eid, seatB, reruns: `http://127.0.0.1:${bPort}/reruns`,
    get a() { return w.a; },
    passes: () => asked.filter((u) => u.startsWith(`http://127.0.0.1:${bPort}/reruns?round=${key}`)).length,
    async restartA() { await w.a.close(); await openA(); } };
}

const ruledHereUnwritten = (w) => resultFinality(w.a.round, w.rid, w.eid).state === 'VOID' && !w.a.round.noQuorum(w.eid);

/** Once the start's work is done, three more passes run no close logic. */
async function passesCloseNothing(w) {
  await wait(1500);
  const last = w.a.stakes();
  const passes = w.passes();
  assert.ok(await until(() => w.passes() >= passes + 3), 'the watch still passes over the round, asking its peer for re-runs');
  assert.ok(w.a.stakes() === last, 'no close logic ran on those passes');
}

test('a FORFEIT round closed days ago is closed at a start, and not again on later passes', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  const [mine] = w.a.round.results(w.rid, w.eid);
  assert.equal(decodePlayerResult(splitSignedResult(mine.bytes).body).outcome, 'FORFEIT');
  assert.ok(ruledHereUnwritten(w), 'the seat reads §13C\'s VOID and wrote none');
  await passesCloseNothing(w);
  await w.restartA();
  assert.ok(ruledHereUnwritten(w), 'and the next start reads it the same way');
  await passesCloseNothing(w);
});

test('a peer it cannot reach is asked on every pass, and its agreed re-run, taken later, closes the round again', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  answers.set(w.reruns, unreachable);
  await passesCloseNothing(w);
  const last = w.a.stakes();
  const shape = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, w.eid)[0].bytes).body);
  const signed = [w.a.round.identity, w.seatB].map((seat) => {
    const x = { contradictedRunId: NO_RUN, signedAtMs: windowsOf(w.c).finalAfterMs + 100n, result: { ...shape, nodePubkey: seat.pubkey } };
    return joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), seat.secret));
  });
  answers.set(w.reruns, () => new Response(Buffer.concat(signed)));
  assert.ok(await until(() => resultFinality(w.a.round, w.rid, w.eid).state === 'PROVISIONALLY_FINAL'), resultFinality(w.a.round, w.rid, w.eid).why);
  assert.ok(await until(() => w.a.stakes() !== last), 'the close logic ran on the run it took');
});
