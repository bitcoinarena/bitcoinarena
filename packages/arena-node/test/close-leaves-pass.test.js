// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLOSED ROUND LEAVES THE CLOSE PASS (kanban #6022, #5976; measured on a live seat: 8 FORFEIT rounds closed 23 h to 2.3 days earlier,
// the close logic run again for each of them every minute). §13C rules such an entry VOID by the clock, and a seat that looks after the
// re-run window's grace writes nothing: the watch read it as a run still short of its posting and ran the whole close logic on every pass.
// Its peers are still asked for their re-runs once on every pass, so a seat that could not reach one takes its agreed re-run later,
// and what that one call turns (FINAL, or §13C's outcome written) runs the close in the same pass.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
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
import { decodePlayerResult, splitSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, rerunResultId, joinSignedRerun, runOf } from '../../arena-protocol/src/rerun.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { NO_QUORUM_RERUN_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const LATE_MS = 7200000;   // past the re-run window's grace; the block clock mines a block a second, so no days
const THIRD = 'https://third.invalid';   // a drawn seat with no daemon
const lines = [];
const asked = [];
const log = console.log;
console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
// EACH PASS OF A FINALITY WATCH IS NUMBERED, and every request says which one made it: the watch's timer runs its `tick`.
const inPass = new AsyncLocalStorage();
let passes = 0;
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => (fn.name === 'tick'
  ? realTimeout(() => inPass.run(++passes, fn), ms, ...rest) : realTimeout(fn, ms, ...rest));
const realFetch = globalThis.fetch;
const answers = new Map();   // URL prefix -> the answer given in the peer's place, the longest prefix first
globalThis.fetch = (url, o) => {
  asked.push({ url: String(url), pass: inPass.getStore() });
  const [stand] = [...answers].filter(([prefix]) => String(url).startsWith(prefix)).sort(([a], [b]) => b.length - a.length);
  return stand ? Promise.resolve(stand[1]()) : realFetch(url, o);
};
const unreachable = () => new Response('', { status: 503 });
const nothing = () => new Response('');

const until = async (ok, ms = 20000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(50)) if (ok()) return true; return ok(); };

/**
 * A walk-away FORFEIT per player that seats A and B signed and A never saw published, A reopened hours later and B gone: the
 * start picks the round up and closes it, and A reads §13C's VOID that it never writes. `third` draws a seat that only has a key,
 * and B's result reaches A after the window: A held no quorum in time, so it has no run to ask FINAL signatures for.
 */
async function forfeitReopened(t, { players = 1, third = false } = {}) {
  const dbA = openStore(':memory:');
  const dbB = openStore(':memory:');
  const mk = (db, port = 0, more = {}) => serve(db, { plugins: HOSTED, port, ...opts, finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500 }, ...more });
  const w = { a: null, b: null };
  t.after(async () => { answers.clear(); for (const d of [w.a, w.b]) if (d) await d.close().catch(() => {}); });
  w.a = await mk(dbA);
  w.b = await mk(dbB);
  const aPort = w.a.port;
  const bPort = w.b.port;
  const peer = `http://127.0.0.1:${bPort}`;
  answers.set(`${peer}/postings`, unreachable);   // seat B's posting never reaches seat A: its own alone, so never published
  const wire = () => {
    for (const [d, port] of [[w.a, bPort], [w.b, aPort]]) {
      if (!d) continue;
      const there = [`http://127.0.0.1:${port}`, ...more];
      d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
    }
  };
  const secret = rand(32);
  const spare = third ? [{ secret, pubkey: schnorr.getPublicKey(secret) }] : [];
  const more = third ? [THIRD] : [];
  answers.set(THIRD, unreachable);
  answers.set(`${THIRD}/receipts`, nothing);
  wire();
  const c = presentDay({ ...contractFor([w.a.round.pubkey, w.b.round.pubkey, ...spare.map((s) => s.pubkey)], BigInt(WINDOW_MS), ['http://127.0.0.1:1']),
    stakeMsat: 0n, federationId: new Uint8Array(32), protocolVersion: NO_QUORUM_RERUN_VERSION }, testNow() + 2000);
  const rid = roundId(c);
  const entries = Array.from({ length: players }, () => ({ roundId: rid, playerPubkey: schnorr.getPublicKey(rand(32)),
    sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n,
    joinTick: 0, worldSecret: WINNER.worldSecret, vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
    stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
    claimKeyAttestationRef: new Uint8Array(32) }));
  const eids = entries.map((entry) => entryId(entry));
  for (const d of [w.a, w.b]) {
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201);
    assumeAssigned(d.round, rid, c.nodes);
    for (const entry of entries)
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) })).status, 201);
  }
  await wait(Number(roundEndMs(c)) - testNow() + 100);
  for (const d of [w.a, w.b]) await say(d.port, `close ${toHex(rid)}`);
  for (const d of [w.a, w.b]) await d.stakes();
  assert.ok(await until(() => eids.every((eid) => w.a.round.results(rid, eid).length === 2)), 'both seats signed the walk-away');
  const seats = [w.a.round.identity, w.b.round.identity, ...spare];
  const late = third ? eids.flatMap((eid) => w.a.round.results(rid, eid).filter((r) => toHex(r.nodePubkey) !== toHex(w.a.round.pubkey))
    .map((r) => ({ eid, bytes: r.bytes }))) : [];
  for (const { eid } of late) w.a.round.db.prepare('DELETE FROM results WHERE entry_id = ? AND node_pubkey != ?').run(eid, w.a.round.pubkey);
  await w.a.close();
  await w.b.close();
  w.b = null;
  answers.set(`${peer}/receipts`, nothing);   // a walk-away is closed only with every seat heard: B holds no receipt
  skipTo(Number(roundEndMs(c)) + LATE_MS);
  for (const { eid, bytes } of late) {
    const result = decodePlayerResult(splitSignedResult(bytes).body);
    w.a.round.putResult(rid, eid, result.nodePubkey, resultId(result), bytes);
  }
  const key = toHex(rid);
  const at = (door, eid) => `${peer}/${door}?round=${key}&entry=${toHex(eid)}`;
  const picked = () => lines.filter((l) => l.startsWith(`[close] ${key.slice(0, 16)} closed with`)).length;
  const openA = async () => {
    const had = picked();
    // the peers from the start: its walk closes the round before any later wiring
    w.a = await mk(dbA, aPort, { peers: [peer, ...more] });
    wire();
    assert.ok(await until(() => picked() > had), 'the start picked the round up');
    await w.a.stakes();
  };
  answers.set(`${peer}/reruns`, nothing);   // reached, and it holds no re-run
  await openA();
  return { c, rid, eids, seats, peer, at,
    get a() { return w.a; },
    async restartA() { await w.a.close(); await openA(); } };
}

const stateAt = (w, eid = w.eids[0]) => resultFinality(w.a.round, w.rid, eid).state;
const ruledHereUnwritten = (w) => stateAt(w) === 'VOID' && !w.a.round.noQuorum(w.eids[0]);

/** What each of the next `n` whole passes asked its peer: how often for the first entry's re-runs, and for its postings (a close asks those). */
async function nextPasses(w, n) {
  const from = passes;
  assert.ok(await until(() => passes > from + n), `the watch made ${n} more passes`);
  return Array.from({ length: n }, (_, i) => {
    const made = (door) => asked.filter((q) => q.pass === from + 1 + i && q.url === w.at(door, w.eids[0])).length;
    return { reruns: made('reruns'), postings: made('postings') };
  });
}

/** Once the start's work is done, each of three passes asks the peer for re-runs once and runs no close logic. */
async function passesCloseNothing(w) {
  await wait(1500);
  const last = w.a.stakes();
  assert.deepEqual(await nextPasses(w, 3), Array(3).fill({ reruns: 1, postings: 0 }));
  assert.ok(w.a.stakes() === last, 'no close logic ran on those passes');
}

/** The entry's run as each of `seats` would re-run it, inside the window that closed hours ago. */
function rerunsBy(w, seats, eid) {
  const shape = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body);
  return Buffer.concat(seats.map((seat) => {
    const x = { contradictedRunId: NO_RUN, signedAtMs: windowsOf(w.c).finalAfterMs + 100n, result: { ...shape, nodePubkey: seat.pubkey } };
    return joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), seat.secret));
  }));
}

test('a FORFEIT round past its re-run window is closed at a start, and not again on later passes', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  const [mine] = w.a.round.results(w.rid, w.eids[0]);
  assert.equal(decodePlayerResult(splitSignedResult(mine.bytes).body).outcome, 'FORFEIT');
  assert.ok(ruledHereUnwritten(w), 'the seat reads §13C\'s VOID and wrote none');
  await passesCloseNothing(w);
  await w.restartA();
  assert.ok(ruledHereUnwritten(w), 'and the next start reads it the same way');
  await passesCloseNothing(w);
});

test('a peer it cannot reach is asked on every pass, and its agreed re-run, taken later, closes the round again', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  answers.set(`${w.peer}/reruns`, unreachable);
  await passesCloseNothing(w);
  const last = w.a.stakes();
  const signed = rerunsBy(w, w.seats, w.eids[0]);
  answers.set(`${w.peer}/reruns`, () => new Response(signed));
  assert.ok(await until(() => stateAt(w) === 'PROVISIONALLY_FINAL'), resultFinality(w.a.round, w.rid, w.eids[0]).why);
  assert.ok(await until(() => w.a.stakes() !== last), 'the close logic ran on the run it took');
});

test('an agreed re-run that goes straight to FINAL, its signatures in the same call, settles that pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true });
  answers.set(`${w.peer}/reruns`, unreachable);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  assert.equal(resultFinality(w.a.round, w.rid, w.eids[0]).askFinalOn, undefined, 'no run to ask FINAL signatures for before the re-runs');
  const [, ...others] = w.seats;   // two of the three drawn, not this seat: a re-run and FINAL from each
  const signed = rerunsBy(w, others, w.eids[0]);
  const runId = runOf(decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, w.eids[0])[0].bytes).body));
  for (const [i, door] of [w.peer, THIRD].entries())
    answers.set(`${door}/final-sig`, () => new Response(signFinalSig({ roundId: w.rid, entryId: w.eids[0], runId, signerPubkey: others[i].pubkey,
      signedAtMs: BigInt(testNow()) }, (d) => schnorr.sign(d, others[i].secret))));
  answers.set(`${w.peer}/reruns`, () => new Response(signed));
  const settled = () => lines.some((l) => l.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`) && l.includes('live=FINAL settle=final'));
  assert.ok(await until(() => stateAt(w) === 'FINAL'), resultFinality(w.a.round, w.rid, w.eids[0]).why);
  assert.ok(await until(settled, 5000), 'the close logic ran on the FINAL run');
});

test('§13C\'s outcome written by that call runs the close', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  const last = w.a.stakes();
  // as a pass reads it that crossed the re-run deadline after its close: VOID, unwritten, the round still waiting on it
  const graceAt = Number(windowsOf(w.c).rerunDeadlineMs) + 1000;
  w.a.round.now = () => graceAt;
  assert.ok(await until(() => w.a.round.noQuorum(w.eids[0])), 'the pass wrote the outcome');
  assert.ok(await until(() => w.a.stakes() !== last, 5000), 'the close logic ran on it');
});

test('a ruled entry beside one still waiting is asked for once per pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2 });
  const [ruledEid, waitingEid] = w.eids;
  const signed = rerunsBy(w, w.seats, waitingEid);
  answers.set(w.at('reruns', waitingEid), () => new Response(signed));
  answers.set(w.at('reruns', ruledEid), unreachable);
  assert.ok(await until(() => stateAt(w, waitingEid) === 'PROVISIONALLY_FINAL'), resultFinality(w.a.round, w.rid, waitingEid).why);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  assert.deepEqual(await nextPasses(w, 3), Array(3).fill({ reruns: 1, postings: 1 }));
});
