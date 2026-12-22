// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT close-leaves-pass.test.js AND close-runs-again.test.js SHARE (kanban #6022): the numbered passes of a finality watch, the [money]
// lines and requests it makes, the answers given in a peer's place, and a walk-away round reopened hours later.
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
import { encodeTranscriptPosting, transcriptPostingId, joinSignedPosting } from '../../arena-protocol/src/posting.js';
import { NO_QUORUM_RERUN_VERSION } from '../../arena-protocol/src/constants.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

process.env.ARENA_POCKET_GOSSIP_MS = '3600000';   // close() leaves that timer running, and a shutdown test closes the store under it
const LATE_MS = 7200000;   // past the re-run window's grace; the block clock mines a block a second, so no days
const THIRD = 'https://third.invalid';   // a drawn seat with no daemon
export const lines = [];
export const money = [];   // the [money] lines, each with the pass that printed it
export const asked = [];
// EACH PASS OF A FINALITY WATCH IS NUMBERED, and every request says which one made it: the watch's timer runs its `tick`.
export const inPass = new AsyncLocalStorage();
export let passes = 0;
// Both run once. `between`: when one pass has ended and before the next starts. `onMoney`: inside the next close that prints a
// [money] line, after it read its runs and before it returns.
export const once = { between: null, onMoney: null };
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => (fn.name === 'tick'
  ? realTimeout(async () => { const run = once.between; once.between = null; if (run) await run(); inPass.run(++passes, fn); }, ms, ...rest)
  : realTimeout(fn, ms, ...rest));
const log = console.log;
console.log = (...a) => {
  const text = a.join(' ');
  lines.push(text);
  if (text.startsWith('[money] ')) {
    money.push({ text, pass: inPass.getStore() });
    const run = once.onMoney;
    once.onMoney = null;
    run?.();
  }
  log(...a);
};
const realFetch = globalThis.fetch;
export const answers = new Map();   // URL prefix -> the answer given in the peer's place, the longest prefix first
globalThis.fetch = (url, o) => {
  asked.push({ url: String(url), pass: inPass.getStore() });
  const [stand] = [...answers].filter(([prefix]) => String(url).startsWith(prefix)).sort(([a], [b]) => b.length - a.length);
  return stand ? Promise.resolve(stand[1]()) : realFetch(url, o);
};
export const unreachable = () => new Response('', { status: 503 });
export const nothing = () => new Response('');

export const until = async (ok, ms = 20000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(50)) if (ok()) return true; return ok(); };

/**
 * A walk-away FORFEIT per player that seats A and B signed and A never saw published, A reopened hours later and B gone: the
 * start picks the round up and closes it, and A reads §13C's VOID that it never writes. `third` draws a seat that only has a key.
 * `late` has B's result reach A after the window: A held no quorum in time, so it has no run to ask FINAL signatures for.
 */
export async function forfeitReopened(t, { players = 1, third = false, late = false } = {}) {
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
export const finalSigBy = (w, seat, eid, runId) => signFinalSig({ roundId: w.rid, entryId: eid, runId, signerPubkey: seat.pubkey, signedAtMs: BigInt(testNow()) },
  (d) => schnorr.sign(d, seat.secret));

/** The two other drawn seats' FINAL signatures on the entry's run, POSTed to A as a seat pushes its own. */
export async function pushFinal(w, eid) {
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
export const paidFinal = (w, eid) => money.find((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)
  && m.text.includes(`${toHex(eid).slice(0, 8)} FORFEIT agreed=y live=FINAL settle=final`));

/** The two ruled entries in the order one pass asks for their re-runs. */
export async function askOrder(w) {
  const next = passes + 1;
  assert.ok(await until(() => passes > next), 'the watch passes over the round');
  const order = asked.filter((q) => q.pass === next).flatMap((q) => w.eids.filter((eid) => q.url === w.at('reruns', eid)));
  assert.equal(order.length, 2, 'one pass asks for both');
  return order;
}

export const stateAt = (w, eid = w.eids[0]) => resultFinality(w.a.round, w.rid, eid).state;
export const ruledHereUnwritten = (w) => stateAt(w) === 'VOID' && !w.a.round.noQuorum(w.eids[0]);

/** What each of the next `n` whole passes asked its peer: how often for the first entry's re-runs, and for its postings (a close asks those). */
export async function nextPasses(w, n) {
  const from = passes;
  assert.ok(await until(() => passes > from + n), `the watch made ${n} more passes`);
  return Array.from({ length: n }, (_, i) => {
    const made = (door) => asked.filter((q) => q.pass === from + 1 + i && q.url === w.at(door, w.eids[0])).length;
    return { reruns: made('reruns'), postings: made('postings') };
  });
}

/** Once the start's work is done, each of three passes asks the peer for re-runs once and runs no close logic. */
export async function passesCloseNothing(w) {
  await wait(1500);
  const last = w.a.stakes();
  assert.deepEqual(await nextPasses(w, 3), Array(3).fill({ reruns: 1, postings: 0 }));
  assert.ok(w.a.stakes() === last, 'no close logic ran on those passes');
}

/** The entry's run as each of `seats` would re-run it, inside the window that closed hours ago. */
export function rerunsBy(w, seats, eid) {
  const shape = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body);
  return Buffer.concat(seats.map((seat) => {
    const x = { contradictedRunId: NO_RUN, signedAtMs: windowsOf(w.c).finalAfterMs + 100n, result: { ...shape, nodePubkey: seat.pubkey } };
    return joinSignedRerun(encodeRerunResult(x), schnorr.sign(rerunResultId(x), seat.secret));
  }));
}

/** The entry's re-run and a FINAL signature, answered by the two other drawn seats (`late` rounds): one ask takes it to FINAL. */
export function answerToFinal(w, eid) {
  const [, ...others] = w.seats;   // two of the three drawn, not this seat: a re-run and FINAL from each
  const signed = rerunsBy(w, others, eid);
  const runId = runOf(decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body));
  for (const [i, door] of [w.peer, THIRD].entries())
    answers.set(`${door}/final-sig?round=${toHex(w.rid)}&entry=${toHex(eid)}`, () => new Response(finalSigBy(w, others[i], eid, runId)));
  answers.set(w.at('reruns', eid), () => new Response(signed));
}

/** Seats A's and B's postings of the entry's transcript, held here only now: past their deadline, so it still reads VOID, and published. */
export function postLate(w, eid) {
  const { playerPubkey, transcriptHash } = decodePlayerResult(splitSignedResult(w.a.round.results(w.rid, eid)[0].bytes).body);
  for (const seat of w.seats.slice(0, 2)) {
    const p = { roundId: w.rid, playerPubkey, transcriptHash, signerNodePubkey: seat.pubkey, blockHash: new Uint8Array(32).fill(7) };
    w.a.round.putPosting(w.rid, eid, seat.pubkey, joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), seat.secret)));
  }
}

/** The next close throws as it reads the round's entries, as on a locked store. Returns whether it has. */
export function failNextClose(w) {
  const { round } = w.a;
  const real = round.entriesOf;
  let threw = false;
  round.entriesOf = function (...args) {
    if (!threw && new Error().stack.split('\n')[2].includes('settleTheStakes')) { threw = true; throw new Error('database is locked'); }
    return real.apply(this, args);
  };
  return () => threw;
}

export const closesOf = (w) => money.filter((m) => m.text.startsWith(`[money] ${toHex(w.rid).slice(0, 8)}`)).length;
