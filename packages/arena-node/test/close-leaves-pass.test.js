// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CLOSED ROUND LEAVES THE CLOSE PASS (kanban #6022, #5976; measured on a live seat: 8 FORFEIT rounds closed 23 h to 2.3 days earlier,
// the close logic run again for each of them every minute). §13C rules such an entry VOID by the clock, and a seat that looks after the
// re-run window's grace writes nothing: the watch read it as a run still short of its posting and ran the whole close logic on every pass.
// Its peers are still asked for their re-runs once on every pass, so a seat that could not reach one takes its agreed re-run later.
// THE CLOSE RUNS AGAIN when a run it left open reads otherwise, whoever moved it and whenever; when it threw or could not decide yet; and, called
// for by nothing, 30 minutes after it last ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore } from '../src/store.js';
import { Verifier } from '../src/verify.js';
import { serve } from '../src/server.js';
import { resultFinality, NO_RUN } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, contractFor, presentDay, say, opts, wait, object } from './window-fixture.js';
import { seven, win, stateOf, signRun, results, rerunsIn } from './no-quorum-fixture.js';
import { testNow, skipTo } from './test-clock.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { decodePlayerResult, splitSignedResult, resultId, encodePlayerResult, joinSignedResult } from '../../arena-protocol/src/result.js';
import { encodeRerunResult, rerunResultId, joinSignedRerun, runOf, decodeRerunResult, splitSignedRerun } from '../../arena-protocol/src/rerun.js';
import { signFinalSig, decodeFinalSig, splitSignedFinalSig } from '../../arena-protocol/src/final-sig.js';
import { encodeTranscriptPosting, transcriptPostingId, joinSignedPosting } from '../../arena-protocol/src/posting.js';
import { NO_QUORUM_RERUN_VERSION, NO_QUORUM_FINAL_GRACE_MS } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

process.env.ARENA_POCKET_GOSSIP_MS = '3600000';   // close() leaves that timer running, and a shutdown test here closes the store under it
const LATE_MS = 7200000;   // past the re-run window's grace; the block clock mines a block a second, so no days
const THIRD = 'https://third.invalid';   // a drawn seat with no daemon
const lines = [];
const money = [];   // the [money] lines, each with the pass that printed it
const asked = [];
// EACH PASS OF A FINALITY WATCH IS NUMBERED, and every request says which one made it: the watch's timer runs its `tick`.
const inPass = new AsyncLocalStorage();
let passes = 0;
let between = null;   // run once, when one pass has ended and before the next starts
let onMoney = null;   // run once, inside the next close that prints a [money] line: after it read its runs, before it returns
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => (fn.name === 'tick'
  ? realTimeout(async () => { const run = between; between = null; if (run) await run(); inPass.run(++passes, fn); }, ms, ...rest)
  : realTimeout(fn, ms, ...rest));
const log = console.log;
console.log = (...a) => {
  const text = a.join(' ');
  lines.push(text);
  if (text.startsWith('[money] ')) {
    money.push({ text, pass: inPass.getStore() });
    const run = onMoney;
    onMoney = null;
    run?.();
  }
  log(...a);
};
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
 * start picks the round up and closes it, and A reads §13C's VOID that it never writes. `third` draws a seat that only has a key.
 * `late` has B's result reach A after the window: A held no quorum in time, so it has no run to ask FINAL signatures for.
 */
async function forfeitReopened(t, { players = 1, third = false, late = false } = {}) {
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
  const held = late ? eids.flatMap((eid) => w.a.round.results(rid, eid).filter((r) => toHex(r.nodePubkey) !== toHex(w.a.round.pubkey))
    .map((r) => ({ eid, bytes: r.bytes }))) : [];
  for (const { eid } of held) w.a.round.db.prepare('DELETE FROM results WHERE entry_id = ? AND node_pubkey != ?').run(eid, w.a.round.pubkey);
  await w.a.close();
  await w.b.close();
  w.b = null;
  answers.set(`${peer}/receipts`, nothing);   // a walk-away is closed only with every seat heard: B holds no receipt
  skipTo(Number(roundEndMs(c)) + LATE_MS);
  for (const { eid, bytes } of held) {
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

/** `seat`'s FINAL signature on the entry's run, signed now. */
const finalSigBy = (w, seat, eid, runId) => signFinalSig({ roundId: w.rid, entryId: eid, runId, signerPubkey: seat.pubkey, signedAtMs: BigInt(testNow()) },
  (d) => schnorr.sign(d, seat.secret));

/** The two other drawn seats' FINAL signatures on the entry's run, POSTed to A as a seat pushes its own. */
async function pushFinal(w, eid) {
  const runId = resultFinality(w.a.round, w.rid, eid).askFinalOn;
  assert.ok(runId, 'the run takes FINAL signatures');
  for (const seat of w.seats.slice(1)) {
    const res = await realFetch(`http://127.0.0.1:${w.a.port}/final-sig?round=${toHex(w.rid)}&entry=${toHex(eid)}`,
      { method: 'POST', body: finalSigBy(w, seat, eid, runId) });
    assert.equal(res.status, 201, await res.text());
  }
  assert.equal(stateAt(w, eid), 'FINAL');
}

/** The first close that paid on the entry's FINAL run, with its pass. */
const paidFinal = (w, eid) => money.find((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)
  && m.text.includes(`${toHex(eid).slice(0, 8)} FORFEIT agreed=y live=FINAL settle=final`));

/** The two ruled entries in the order one pass asks for their re-runs. */
async function askOrder(w) {
  const next = passes + 1;
  assert.ok(await until(() => passes > next), 'the watch passes over the round');
  const order = asked.filter((q) => q.pass === next).flatMap((q) => w.eids.filter((eid) => q.url === w.at('reruns', eid)));
  assert.equal(order.length, 2, 'one pass asks for both');
  return order;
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

/** The entry's re-run and a FINAL signature, answered by the two other drawn seats (`late` rounds): one ask takes it to FINAL. */
function answerToFinal(w, eid) {
  const [, ...others] = w.seats;   // two of the three drawn, not this seat: a re-run and FINAL from each
  const signed = rerunsBy(w, others, eid);
  const runId = runOf(decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body));
  for (const [i, door] of [w.peer, THIRD].entries())
    answers.set(`${door}/final-sig?round=${toHex(w.rid)}&entry=${toHex(eid)}`, () => new Response(finalSigBy(w, others[i], eid, runId)));
  answers.set(w.at('reruns', eid), () => new Response(signed));
}

/** Seats A's and B's postings of the entry's transcript, held here only now: past their deadline, so it still reads VOID, and published. */
function postLate(w, eid) {
  const { playerPubkey, transcriptHash } = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body);
  for (const seat of w.seats.slice(0, 2)) {
    const p = { roundId: w.rid, playerPubkey, transcriptHash, signerNodePubkey: seat.pubkey, blockHash: new Uint8Array(32).fill(7) };
    w.a.round.putPosting(w.rid, eid, seat.pubkey, joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), seat.secret)));
  }
}

/** The next close throws as it reads the round's entries, as on a locked store. Returns whether it has. */
function failNextClose(w) {
  const { round } = w.a;
  const real = round.entriesOf;
  let threw = false;
  round.entriesOf = function (...args) {
    if (!threw && new Error().stack.split('\n')[2].includes('settleTheStakes')) { threw = true; throw new Error('database is locked'); }
    return real.apply(this, args);
  };
  return () => threw;
}

const closesOf = (w) => money.filter((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)).length;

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

test('a ruled run whose postings arrived late, beside a quiet one, is asked on every pass and closed on the re-run it takes', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  const [late] = w.eids;
  postLate(w, late);
  assert.ok(ruledHereUnwritten(w));
  assert.equal(resultFinality(w.a.round, w.rid, late).published, true);
  await passesCloseNothing(w);
  const last = w.a.stakes();
  const signed = rerunsBy(w, w.seats.slice(1), late);
  answers.set(w.at('reruns', late), () => new Response(signed));
  assert.ok(await until(() => stateAt(w) === 'PROVISIONALLY_FINAL', 5000), resultFinality(w.a.round, w.rid, late).why);
  assert.ok(await until(() => w.a.stakes() !== last, 5000), 'the close logic ran on the run it took');
});

test('an agreed re-run that goes straight to FINAL, its signatures in the same call, settles that pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true, late: true });
  answers.set(`${w.peer}/reruns`, unreachable);
  await wait(1500);
  assert.ok(ruledHereUnwritten(w));
  assert.equal(resultFinality(w.a.round, w.rid, w.eids[0]).askFinalOn, undefined, 'no run to ask FINAL signatures for before the re-runs');
  answerToFinal(w, w.eids[0]);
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

test('a FINAL pushed while another ruled run is asked runs the close in that pass', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  await wait(1500);
  const [first, second] = await askOrder(w);
  let pushedIn;
  answers.set(w.at('reruns', second), async () => {
    if (pushedIn === undefined) { pushedIn = inPass.getStore(); await pushFinal(w, first); }
    return nothing();
  });
  assert.ok(await until(() => paidFinal(w, first), 5000), 'the close logic ran on the pushed FINAL');
  assert.equal(paidFinal(w, first).pass, pushedIn, 'in the pass it was pushed in');
});

test('a FINAL pushed between two passes runs the close on the next', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true });
  await wait(1500);
  let next;
  between = async () => { await pushFinal(w, w.eids[0]); next = passes + 1; };
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran on the pushed FINAL');
  assert.equal(paidFinal(w, w.eids[0]).pass, next, 'on the next pass');
  assert.equal(asked.filter((q) => q.pass === next && q.url === w.at('reruns', w.eids[1])).length, 1, 'whose close alone asks for the other run');
});

test('a shutdown while a ruled run is asked: that pass reads the closed store no more', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await wait(1500);
  const rejected = [];
  const note = (e) => rejected.push(e.message);
  process.on('unhandledRejection', note);
  t.after(() => process.off('unhandledRejection', note));
  const asking = Promise.withResolvers();
  const answer = Promise.withResolvers();
  answers.set(w.at('reruns', w.eids[0]), () => { asking.resolve(); return answer.promise; });
  await asking.promise;
  const store = w.a.round.db;
  await w.a.close();
  store.close();
  answer.resolve(nothing());
  await wait(500);
  assert.deepEqual(rejected, []);
});

test('a shutdown between two ruled runs asks for no other', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2 });
  await wait(1500);
  const [first, second] = await askOrder(w);
  const realImmediate = globalThis.setImmediate;
  t.after(() => { globalThis.setImmediate = realImmediate; });
  let stoppedIn;
  // the pass's next breather after its first ask: the shutdown begins while it waits there
  answers.set(w.at('reruns', first), () => {
    const pass = inPass.getStore();
    if (stoppedIn === undefined) globalThis.setImmediate = (fn, ...rest) => {
      if (inPass.getStore() === pass) { globalThis.setImmediate = realImmediate; stoppedIn = pass; w.a.close(); }
      return realImmediate(fn, ...rest);
    };
    return nothing();
  });
  assert.ok(await until(() => stoppedIn !== undefined, 5000), 'the shutdown began between the two');
  await wait(500);
  assert.equal(asked.filter((q) => q.pass === stoppedIn && q.url === w.at('reruns', second)).length, 0);
});

test('a FINAL pushed between two passes on the only run open runs the close before the watch ends', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1500);
  between = () => pushFinal(w, w.eids[0]);
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran on the pushed FINAL');
});

test('a run that turns FINAL while the close that read it still runs is closed on again', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { third: true });
  await wait(1500);
  onMoney = () => {
    const runId = resultFinality(w.a.round, w.rid, w.eids[0]).askFinalOn;
    for (const seat of w.seats.slice(1)) {
      const bytes = finalSigBy(w, seat, w.eids[0], runId);
      w.a.round.putFinalSig(w.rid, w.eids[0], decodeFinalSig(splitSignedFinalSig(bytes).body), bytes, null, w.a.round.now());
    }
  };
  await w.restartA();
  assert.equal(stateAt(w), 'FINAL');
  assert.ok(await until(() => paidFinal(w, w.eids[0]), 5000), 'the close logic ran again');
});

test('a close that threw runs again, and the other run, taken to FINAL by one ask later, is closed too', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 2, third: true, late: true });
  await wait(1500);
  const [first, second] = w.eids;
  const threw = failNextClose(w);
  answerToFinal(w, first);
  assert.ok(await until(() => paidFinal(w, first), 5000), 'the close that threw ran again');
  assert.ok(threw());
  answerToFinal(w, second);
  assert.ok(await until(() => paidFinal(w, second), 5000), 'and the next move runs it');
});

test('a close that threw runs again, and a FINAL pushed later is closed while a third run keeps the watch', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t, { players: 3, third: true });
  await wait(1500);
  const [first, , third] = w.eids;
  const threw = failNextClose(w);
  await pushFinal(w, third);
  assert.ok(await until(() => paidFinal(w, third), 5000), 'the close that threw ran again');
  assert.ok(threw());
  await pushFinal(w, first);
  assert.ok(await until(() => paidFinal(w, first), 5000), 'and the next move runs it');
});

test('a close that waits for a no-quorum decision runs until it is written', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  const real = Verifier.prototype.settleRound;
  t.after(() => { Verifier.prototype.settleRound = real; });
  Verifier.prototype.settleRound = async () => ({ replayed: [{ entryId: w.eids[0], stored: false, noQuorumPending: true }], gathered: [] });
  await w.restartA();
  let last = w.a.stakes();
  assert.match((await last).why, /still to decide/);
  for (let i = 0; i < 2; i++) {
    assert.ok(await until(() => w.a.stakes() !== last, 5000), 'it ran again');
    last = w.a.stakes();
  }
  w.a.round.putNoQuorum({ entryId: w.eids[0], roundId: w.rid, outcome: 'FORFEIT', why: 'equivocation' });
  assert.ok(await until(() => closesOf(w) && money.at(-1).text.includes('live=FORFEIT settle=final'), 5000), 'the close took the decision');
});

test('a round with nothing new is closed once, 30 minutes after its last close', { timeout: 60000 }, async (t) => {
  const w = await forfeitReopened(t);
  await passesCloseNothing(w);
  const had = closesOf(w);
  skipTo(testNow() + 30 * 60000);
  assert.ok(await until(() => closesOf(w) > had, 5000), 'the close logic ran');
  await passesCloseNothing(w);
  assert.equal(closesOf(w), had + 1);
});

/** Seven seats, and a run whose re-run agreed and is posted: it waits, PROVISIONALLY_FINAL, for FINAL signatures that nobody sends here. */
async function waitingRerun(t) {
  const w = await seven({ finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500, rerunMs: 60000 } });
  t.after(() => w.close());
  const { round } = w.holder;
  signRun(w, 'agrees', () => ({}));
  const eid = results(w, 'dissents', 3);   // 4 of 7 in time: no quorum, so the entry goes to the re-run window
  const at = win(w);
  skipTo(at.finalAfterMs + 50);
  // a fifth result, late: the run has its quorum (so the close lists it) but not in time
  const mine = round.results(w.rid, eid).find((r) => toHex(r.nodePubkey) === toHex(round.pubkey));
  const late = { ...decodePlayerResult(splitSignedResult(mine.bytes).body), nodePubkey: schnorr.getPublicKey(w.others[3]) };
  round.putResult(w.rid, eid, late.nodePubkey, resultId(late), joinSignedResult(encodePlayerResult(late), schnorr.sign(resultId(late), w.others[3])));
  await w.finalBy('agrees', 5);
  assert.ok(await until(() => round.reruns(w.rid, eid).length === 1), 'the holder re-ran');
  rerunsIn(w, 4, { keys: w.others.slice(1), over: { score: 77 } });
  rerunsIn(w, 1, { over: { score: 77 } });
  const other = round.reruns(w.rid, eid).find((r) => toHex(r.signerNodePubkey) !== toHex(round.pubkey));
  const { result } = decodeRerunResult(splitSignedRerun(other.bytes).body);
  for (const secret of w.others.slice(0, 5)) {
    const signerNodePubkey = schnorr.getPublicKey(secret);
    const p = { roundId: w.rid, playerPubkey: result.playerPubkey, transcriptHash: result.transcriptHash, signerNodePubkey, blockHash: new Uint8Array(32).fill(7) };
    round.putPosting(w.rid, eid, signerNodePubkey, joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), secret)));
  }
  assert.equal(stateOf(w, eid).state, 'PROVISIONALLY_FINAL', stateOf(w, eid).why);
  const linesOn = (state) => money.filter((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)
    && m.text.includes(`${toHex(eid).slice(0, 8)} FAILED agreed=y live=${state}`)).length;
  assert.ok(await until(() => linesOn('PROVISIONALLY_FINAL') > 0), 'the close lists it waiting');
  return { w, eid, at, linesOn };
}

test('a waiting run is closed when its window closes, and again when a second objection then turns it VOID', { timeout: 90000 }, async (t) => {
  const { w, eid, at, linesOn } = await waitingRerun(t);
  const { round } = w.holder;
  await wait(1500);
  const had = closesOf(w);
  await wait(1500);
  assert.equal(closesOf(w), had, 'nothing moved: no close');
  skipTo(at.ownCloseMs + 1000);
  assert.ok(await until(() => closesOf(w) > had, 5000), 'the close logic ran when the window closed');
  await wait(1200);
  assert.equal(closesOf(w), had + 1, 'once');
  skipTo(at.ownCloseMs + 2000);
  const said = await object(w, eid);
  assert.equal(said.status, 201, await said.clone().text());
  assert.equal(stateOf(w, eid).state, 'VOID', stateOf(w, eid).why);
  assert.equal(round.noQuorum(eid), null, 'unwritten');
  assert.ok(await until(() => linesOn('VOID') > 0, 5000), 'the close logic ran on the VOID');
});

test('the no-quorum grace ends on a waiting run whose window has closed: the next pass closes and asks for the settlement', { timeout: 90000 }, async (t) => {
  const { w, eid, at } = await waitingRerun(t);
  const { settlements } = w.holder;
  settlements.retryUnsettled = async () => [];   // the finality watch alone: this asks for unsettled rounds on its own, by the clock
  let settled = 0;
  const settle = settlements.settle.bind(settlements);
  settlements.settle = (...args) => { settled++; return settle(...args); };
  // no close is still running: the last one is over, and two passes later it is still the last
  const atRest = async () => {
    for (const stop = Date.now() + 10000; Date.now() < stop;) {
      const last = w.holder.stakes();
      await last;
      const from = passes;
      await until(() => passes > from + 2);
      if (w.holder.stakes() === last) return true;
    }
    return false;
  };
  const first = closesOf(w);
  skipTo(at.ownCloseMs + 1000);
  assert.ok(await until(() => closesOf(w) > first, 5000) && await atRest(), 'the close on its closed window is over');
  assert.equal(stateOf(w, eid).holdsRound, true, 'the round waits out the grace');
  assert.equal(settled, 0);
  const had = closesOf(w);
  skipTo(at.ownFinalAfterMs + Number(NO_QUORUM_FINAL_GRACE_MS) + 1000);
  assert.ok(await until(() => settled > 0, 5000), 'the settlement is asked for');
  assert.equal(stateOf(w, eid).state, 'PROVISIONALLY_FINAL', 'with the run still waiting');
  assert.ok(await atRest());
  assert.equal(closesOf(w), had + 1, 'one more close');
});

test('every run objected and re-run between two passes: the round stops waiting once their first window has closed', { timeout: 90000 }, async (t) => {
  const w = await seven({ finality: { everyMs: 100, maxEveryMs: 200, windowMs: 500 } });
  t.after(() => w.close());
  const { round, settlements } = w.holder;
  const names = ['agrees', 'dissents'];
  for (const name of names) signRun(w, name, () => ({}));
  const listed = (name) => money.some((m) => m.text.includes(`${toHex(w.runs[name].eid).slice(0, 8)} FAILED agreed=y live=PROVISIONALLY_FINAL`));
  const at = win(w);
  skipTo(at.openMs + 50);
  assert.ok(await until(() => names.every(listed)), 'the close lists them waiting');
  let settled = 0;
  const settle = settlements.settle.bind(settlements);
  settlements.settle = (...args) => { settled++; return settle(...args); };
  await wait(1500);
  assert.equal(settled, 0, 'the round waits on their first window');
  await new Promise((done) => {
    between = () => {
      for (const name of names) {
        round.object(w.rid, w.runs[name].eid, null, new Uint8Array([1]), testNow());
        w.rerunBy(name, 6);
      }
      done();
    };
  });
  for (const name of names) assert.ok(stateOf(w, w.runs[name].eid).rerun.runId, `${name} is on its re-run`);
  skipTo(at.closeMs + 1000);
  assert.ok(await until(() => settled > 0, 5000), 'the round settles without them');
});
