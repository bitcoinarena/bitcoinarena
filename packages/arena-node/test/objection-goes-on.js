// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// A PIECE OF AN HONEST RUN IS NO OBJECTION AT A SEAT THAT WAS AWAY WHILE IT WAS PLAYED (kanban #7199). One whole seat and its POST /objection, six other
// seats of the committee as keys and two GET doors: the seat holds the round, the entry and the signed results, and of the run what `holds` says.
import { BODY_MOST } from '../src/body-read.js';
import { cappedFetch } from '../src/fetch-routes.js';
import { test as everyTest } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { coreForRound } from '../src/arbiter.js';
import { replay } from '../src/replay.js';
import { replayFormOf } from '../src/objection-check.js';
import { resultFrom, runId, signResult } from '../src/verdict.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { decodeObjectionBundle } from '../../arena-protocol/src/objection.js';
import { auditorNet, RoundAuditor } from '../src/round-auditor.js';
import { assumeAssigned } from './assignment.js';
import { WINDOW_MS, WINNER, GENESIS_HASH, contractFor, bedFrom, loaded, playFor, say, opts, wait, rand, b32 } from './window-fixture.js';
import { getEventListeners } from 'node:events';
import { createAuditDesk } from '../src/audit-seat.js';
import { testNow, skipTo } from './test-clock.js';
import { HOSTED } from './plugins/hosted.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { canonicalMaxBytes } from '../../arena-protocol/src/audit-answers.js';
import { BLOCK_TICKS as RUN_TICKS } from '../../nextblock/src/rules/gate.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { encodeTranscriptPosting, transcriptPostingId, joinSignedPosting } from '../../arena-protocol/src/posting.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { joinSignedResult } from '../../arena-protocol/src/result.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';

// One file of them all runs longer than a check on GitHub waits for a file: objection-goes-on-1 to -8.test.js each run every eighth one of these
const [PART, PARTS] = (process.env.OBJECTION_GOES_ON_PART || '0/1').split('/').map(Number);
let turn = 0;
// the emergency stop of a case and nothing else: it checks no speed (17 s on an idle machine at GitHub, over 55 s on a slow one)
const STOP_MS = 150000;
const test = (...args) => (turn++ % PARTS === PART ? everyTest(...args) : undefined);

// a beacon under which the scripted winner DELIVERS at protocol 42 (under RANDOMNESS, with no prices, its run ends FAILED/0)
const BEACON = b32(0x9c), tape = playFor(WINNER, BEACON);
const K = WINNER.ticks / 2, cat = (l) => new Uint8Array(Buffer.concat(l));
/** `holds`: marks (each with the batches under it) the seat took. `ran`: marks the run has. `cut`: marks in the bundle. `peers`: how many answer, `shows`: marks they show. `signs`: null, the replay's answer; `over`: marks its transcript has. */
async function posted({ holds = 0, ran = 3, cut = 1, peers = 6, shows = ran, signs = null, over = ran, serves = null, wrong = false, next = [], late = false, fat = false, servesNext = false, early = null }) {
  const others = Array.from({ length: 6 }, () => { const sk = schnorr.utils.randomSecretKey(); return { sk, pk: schnorr.getPublicKey(sk) }; });
  // `serves`: ms after the post from which the peers that answer hand out the transcript the result names (null: never), or { fromAsk: n }:
  // from the n-th GET /canonical after the post on, whatever the time (kanban #8252: a slow door ate 7 s before the first ask)
  let marks = [], receipts = [], signReceipt = null, asked = 0, namedBytes = null, postedAt = Infinity, canonicalAsks = 0, dropped = null;
  // `early` (kanban #7788): what happens at the door before this seat can judge; it gets the parts and answers for the case
  let noBeacon = false; const doors = [], puts = [];
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, randomnessFor: (q) => ({ ...opts.randomnessFor(q), hash: BEACON, ...(noBeacon ? { hash: undefined } : {}) }), finality: { everyMs: 100000 } });
  try {
    for (let i = 0; i < 6; i++) {
      const s = createServer((q, r) => { const at = q.url.split('?')[0];
        if (at === '/checkpoints' || at === '/receipts') asked++;
        if (at === '/canonical' && postedAt !== Infinity) canonicalAsks++;
        if (i >= peers) return q.socket.destroy();
        if (at === '/checkpoints') { return r.end(cat(marks.slice(0, shows).map((m) => m.bytes))); }
        if (at === '/receipts') return r.end(cat(receipts.slice(0, shows).flat()));
        // `fat`: the first seat announces one byte more than a canonical transcript of the round can have, and stays open
        if (fat && i === 0 && at === '/canonical' && postedAt !== Infinity) { if (!dropped) dropped = new Promise((go) => { r.on('close', () => go(true)); });
          r.writeHead(200, { 'content-length': canonicalMaxBytes(RUN_TICKS) + 1 }); return r.write(new Uint8Array(1000)); }
        if (at === '/canonical' && serves !== null && namedBytes && (serves.fromAsk ? canonicalAsks >= serves.fromAsk : Date.now() - postedAt >= serves)) return r.end(Buffer.from(wrong ? cat([namedBytes, new Uint8Array(1)]) : namedBytes));
        r.statusCode = 404; return r.end('no'); });
      await new Promise((go) => s.listen(0, '127.0.0.1', go)); doors.push(s);
    }
    const urls = doors.map((s) => `http://127.0.0.1:${s.address().port}`);
    d.verifier.peers = urls; d.stakeSecrets.peers = urls; d.dkg.peers = urls;
    const start = BigInt(testNow() + 3000);
    const c = { ...contractFor([d.round.pubkey, ...others.map((o) => o.pk)], BigInt(WINDOW_MS), [`http://127.0.0.1:${d.port}`, ...urls]), stakeMsat: 0n, federationId: new Uint8Array(32),
      protocolVersion: 42, startTimeMs: start, entryCloseMs: start - 200n, committeeTimeMs: start - 60000n };
    const rid = roundId(c), session = ed25519.utils.randomSecretKey();
    const r0 = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) }); assert.equal(r0.status, 201, await r0.text());
    assumeAssigned(d.round, rid, c.nodes);
    const z = (n) => new Uint8Array(n), none = { txid: z(32), outIdx: 0n };
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
      worldSecret: tape.worldSecret, vssSharesRef: z(32), stakePoint: z(33), feePreimage: z(32), stakeLockOutpoint: none, feeLockOutpoint: none, claimKeyAttestationRef: z(32) };
    const eid = entryId(entry), q = `round=${toHex(rid)}&entry=${toHex(eid)}`;
    const r1 = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry), headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) } });
    assert.equal(r1.status, 201, await r1.text());
    while (testNow() < Number(start) + 100) await wait(50);
    // THE RUN: a mark at tick 0 over GENESIS, one in the middle, one at its end; five of the other seats receipt each
    const st = init(seedWordForEntry(entry, BEACON)), batches = [], answers = [];
    let head = GENESIS_HASH, previousHash = NO_PREVIOUS;
    for (let n = 0; n < ran; n++) {
      if (n) { const from = (n - 1) * K, ticks = Array.from({ length: K }, (_, i) => tape.words(from + i));
        const b = { roundId: rid, entryId: eid, previousHash: head, firstTick: from, ticks, liquidations: [], loads: bedFrom(from) };
        if (!from) loaded(st); for (const w of ticks) step(st, ...w);
        head = batchId(b); batches.push(b);
        skipTo(Math.max(testNow(), Number(start) + Math.ceil(n * K * 1000 / 60) + 500));
        if (n < holds) answers.push(await say(d.port, signedBatchOf(b, (id) => ed25519.sign(id, session)))); }
      const m = { roundId: rid, entryId: eid, tick: n * K, stateHash: Uint8Array.from(Buffer.from(stateHash(st), 'hex')), inputChainHash: head, previousHash, sessionPubkey: entry.sessionPubkey };
      previousHash = checkpointId(m); marks.push({ tick: m.tick, bytes: joinSigned(encodeCheckpoint(m), ed25519.sign(previousHash, session)) });
      const of = previousHash; signReceipt = (o) => { const x = { checkpointId: of, nodePubkey: o.pk, receivedAtMs: BigInt(testNow()) }; return joinSignedReceipt(encodeCheckpointReceipt(x), schnorr.sign(receiptId(x), o.sk)); };
      receipts.push(others.slice(0, 5).map(signReceipt));
      if (n < holds) { answers.push(await say(d.port, marks[n].bytes)); for (const x of receipts[n]) d.round.takeReceipt(x); }
    }
    skipTo(Number(roundEndMs(c)) + 1000);
    const core = coreForRound(c, rid, HOSTED), blank = z(32);
    const cutTo = (n) => { const bytes = encodeTranscript({ roundId: rid, entryId: eid, batches: batches.slice(0, n - 1), marks: marks.slice(0, n).map((m) => m.bytes) }), t = decodeTranscript(bytes);
      const answer = n === 1 ? { ok: true, outcome: 'FORFEIT', score: 0, coreHash: core.hash } : replay(replayFormOf(t), entry, { core, roundRandomness: BEACON });
      const as = (a, nodePubkey) => { const b = resultFrom({ answer: a, contract: c, entry, transcript: { ...t, hash: transcriptHashFor(t, 42) }, entryId: eid, nodePubkey, stopped: true }); assert.equal(b.ok, true, b.why); return b; };
      return { bytes, answer, as }; };
    // THE COMMITTEE'S RESULT over the whole run, by five of the other seats
    const whole = cutTo(over); let signed;
    for (const o of others.slice(0, 5)) { signed = whole.as(signs ? { ...whole.answer, ...signs } : whole.answer, o.pk); const s = signResult(signed.result, o.sk);
      const bytes = joinSignedResult(signed.encoded, s.signature); puts.push(() => d.round.putResult(rid, eid, o.pk, s.resultId, bytes)); }
    if (!early) for (const put of puts) put();
    const before = resultFinality(d.round, rid, eid).state, claims = [];
    const bundleOf = async (n) => { const piece = cutTo(n), claim = piece.as(piece.answer, blank).result; claims.push(claim); return (await buildObjectionBundle({ base: 'http://unused', fetcher: async () => new Response('none', { status: 404 }), roundId: rid, entryId: eid, signedRunId: runId(signed.result), playerPubkey: entry.playerPubkey,
      claimed: { outcome: claim.outcome, score: claim.score }, transcript: piece.bytes, receipts: cat(receipts.slice(0, n).flat()), protocolVersion: 42 })).bundle; };
    const bundle = await bundleOf(cut), claim = claims[0], more = []; for (const n of next) more.push(await bundleOf(n));
    await wait(200);   // the replays above ran for seconds in this very process: let it see which kept connections have closed since
    asked = 0; namedBytes = whole.bytes; postedAt = Date.now(); const arrivedAt = testNow();
    // `late`: the check of an objection that arrived in time starts when half the time from final_after to the re-run deadline is over
    if (late) { const { finalAfterMs, rerunDeadlineMs, ownFinalAfterMs } = windowsOf(c), real = d.verifier.checkObjection; assert.ok(testNow() < Number(finalAfterMs));
      const at = Number(finalAfterMs + ((rerunDeadlineMs - finalAfterMs) * (late === true ? 2n : late)) / 4n) + 1000; assert.ok(at + 60000 < Number(ownFinalAfterMs));
      d.verifier.checkObjection = (...a) => { skipTo(at); return real.apply(d.verifier, a); }; }
    const post = async (body = bundle) => { const r = await fetch(`http://127.0.0.1:${d.port}/objection?${q}`, { method: 'POST', body }); return { status: r.status, said: (await r.text()).slice(0, 170) }; };
    if (early) {
      const held = [], keep = d.round.putPendingObjection; d.round.putPendingObjection = (...a) => { held.push(a); return keep.apply(d.round, a); };
      const postings = () => { for (const o of others) { const p = { roundId: rid, playerPubkey: signed.result.playerPubkey, transcriptHash: signed.result.transcriptHash, signerNodePubkey: o.pk, blockHash: rand(32) };
      d.round.putPosting(rid, eid, o.pk, joinSignedPosting(encodeTranscriptPosting(p), schnorr.sign(transcriptPostingId(p), o.sk))); } };
      const out = await early({ d, postings, c, rid, eid, entry, canonical: whole.bytes, piece: cutTo(over - 1).bytes, longer: over < ran ? { transcript: cutTo(over + 1).bytes, receipts: cat([...receipts.slice(0, over).flat(), receipts[over][0]]) } : null, receipts: receipts.slice(0, over), signReceipt, others, post, held, run: signed.result, win: windowsOf(c), results: () => { for (const put of puts) put(); }, beacon: (there) => { noBeacon = !there; if (!there) d.round.db.prepare('DELETE FROM round_beacons').run(); },
        stand: (now) => { const f = resultFinality(d.round, rid, eid, now === undefined ? {} : { now }); return `${f.state}${f.signable ? ' signable' : ''}`; }, rows: () => d.round.db.prepare('SELECT COUNT(*) AS n FROM objections').get().n });
      return out;
    }
    const out = { ...(await post()), state: resultFinality(d.round, rid, eid).state, before, signed: `${signed.result.outcome}/${signed.result.score}`, claim: `${claim.outcome}/${claim.score}`,
      took: answers.map((x) => (typeof x === 'string' ? x.slice(0, 60) : x.length)).join(), asked };
    out.ms = Date.now() - postedAt; out.waited = canonicalAsks > 6 || (canonicalAsks > 0 && serves === null);
    if (out.status !== 201) out.again = (await post()).status;
    out.asks = canonicalAsks; out.next = []; out.stored = d.round.db.prepare('SELECT COUNT(*) AS n FROM objections').get().n; if (servesNext) serves = 0;
    for (const b of more) { const n = d.verifier.objectionReplayCount;
      // `late`: a piece that arrived in time and waited behind the first: the check itself is asked, as the door asks it (which refuses a new one by now)
      const r = late ? await d.verifier.checkObjection(rid, eid, b, runId(signed.result), { arrivedMs: arrivedAt }).then((x) => ({ status: x.holds ? 201 : 422, said: x.why })) : await post(b); out.next.push({ ...r, replays: d.verifier.objectionReplayCount - n }); }
    if (fat) out.dropped = dropped && await Promise.race([dropped, wait(5000).then(() => false)]);
    console.log('  FACTS goes on:', JSON.stringify(out));
    return out;
  } finally { await d.close(); for (const s of doors) { s.closeAllConnections(); s.close(); } }
}
const refused = (why) => (r) => { assert.equal(r.status, 422, r.said); assert.match(r.said, why); assert.equal(r.state, r.before); assert.notEqual(r.state, 'SUSPENDED');
  assert.equal(r.signed.split('/')[0], 'DELIVERED'); assert.equal(r.again, 422); assert.equal(r.asked, 0, 'no marks and no receipts are asked for'); };
const taken = (r) => { assert.equal(r.status, 201, r.said); assert.equal(r.state, 'SUSPENDED'); assert.equal(r.asked, 0, 'no marks and no receipts are asked for'); };
// a seat with no receipt of the run of its own takes it (201) and its finality does not read it as one (finality.js receiptsHeld)
const stored = (r) => assert.equal(r.status, 201, r.said);
const atOnce = (then) => (r) => { then(r); assert.equal(r.waited, false, `answered after ${r.ms} ms: nothing had to be waited for`); };
const waited = (then) => (r) => { then(r); assert.equal(r.waited, true, `answered after ${r.ms} ms`); };
const GOES_ON = /goes on/, HELD = /stops at the checkpoint/, LOSS = { outcome: 'FAILED', score: 0 };
const CASES = [
  ['a: the first mark, at a seat that holds nothing of the run', { serves: 0 }, refused(GOES_ON)],
  ['b: the run cut to its second mark, at a seat that holds nothing of the run', { cut: 2, serves: 0 }, refused(GOES_ON)],
  ['b2: the run cut to its second mark, at a seat that holds it to there', { cut: 2, holds: 2, serves: 0 }, refused(GOES_ON)],
  ['b3: the same, one seat of six has the transcript', { cut: 2, holds: 2, serves: 0, peers: 1 }, refused(GOES_ON)],
  ['b4: the same, the bytes come when the seats are asked a second time', { cut: 2, holds: 2, serves: { fromAsk: 7 } }, waited(refused(GOES_ON))],
  ['c1: the first mark, at a seat that holds the run', { holds: 3 }, refused(HELD)],
  ['c2: the run cut to its second mark, at a seat that holds the run', { cut: 2, holds: 3 }, refused(HELD)],
  ['d1: a walk-away signed as a loss, at a seat that holds its one mark', { ran: 1, holds: 1, signs: LOSS }, atOnce(taken)],
  ['d2: the same at a seat that holds nothing', { ran: 1, signs: LOSS }, atOnce(stored)],
  ['d3: a win signed as a loss, at a seat that holds the run', { cut: 3, holds: 3, signs: LOSS }, atOnce(taken)],
  ['d4: the same at a seat that holds nothing', { cut: 3, signs: LOSS }, atOnce(stored)],
  ['d5: the whole run against a result signed over a piece of it, at a seat that holds the first mark', { cut: 3, holds: 1, over: 2, serves: 0 }, atOnce(taken)],
  ['e1: a piece, the bytes never come: taken as before', { cut: 2, holds: 2 }, waited(taken)],
  ['e2: a piece, every other seat silent: taken as before', { cut: 2, holds: 2, peers: 0 }, waited(taken)],
  ['e3: a piece, the bytes handed out are not the ones named: taken as before', { cut: 2, holds: 2, serves: 0, wrong: true }, waited(taken)],
  ['g: the named transcript begins with the piece and does not replay to the signed result', { cut: 2, holds: 2, serves: 0, signs: { outcome: 'DELIVERED', score: 987654 } }, atOnce(taken)],
  ['h: a second piece at a seat that holds the proven bytes is refused without a replay; the whole run is judged by its own', { cut: 1, serves: 0, next: [2, 3] }, (r) => { refused(GOES_ON)(r);
    assert.equal(r.next[0].status, 422); assert.match(r.next[0].said, GOES_ON); assert.equal(r.next[0].replays, 0); assert.equal(r.next[1].status, 422); assert.match(r.next[1].said, /agrees with the signed result/); }],
  ['i: a check that starts past the window of its arrival asks every seat once and does not wait on', { cut: 2, holds: 2, late: true }, (r) => { assert.equal(r.status, 201, r.said); assert.equal(r.asks, 6, 'each seat once'); assert.ok(r.ms < 20000, `${r.ms} ms`); }],
  ['l: a piece whose check starts late, the seats hold the transcript: refused, and a second piece too', { cut: 2, serves: 0, late: true, next: [1] }, (r) => { assert.equal(r.status, 422, r.said); assert.match(r.said, GOES_ON); assert.ok(r.asks > 0); assert.equal(r.stored, 0);   // the state is no measure: with no postings this fixture's entry is SUSPENDED there by the clock alone
   
    assert.equal(r.next[0].status, 422); assert.match(r.next[0].said, GOES_ON); }],
  ['m: an unanswered ask is not kept: the next piece asks again and is refused', { cut: 2, late: true, servesNext: true, next: [1] }, (r) => { assert.equal(r.status, 201, r.said); assert.equal(r.asks, 6);
    assert.equal(r.next[0].status, 422, r.next[0].said); assert.match(r.next[0].said, GOES_ON); }],
  ['n: no time is left for an ask: the piece is not taken, the signed result stands', { cut: 2, serves: 0, late: 3n }, (r) => { assert.equal(r.status, 503, r.said); assert.equal(r.asks, 0); assert.equal(r.stored, 0, 'nothing is taken'); }],
  ['j: a seat that announces more than a canonical transcript can have is dropped, the next one is asked', { cut: 2, holds: 2, serves: 0, fat: true }, (r) => { refused(GOES_ON)(r); assert.equal(r.dropped, true); }],
];
test('k: the auditor posts its objection to every seat, none waits for another\'s answer', { timeout: 30000 }, async () => {
  const id = (n) => new Uint8Array(32).fill(n), rid = id(1), eid = id(2), run = id(3), seats = ['a', 'b', 'c'].map((x) => `https://${x}.example`), posts = [], limits = [];
  let lastAsked; const last = new Promise((go) => { lastAsked = go; });
  const real = AbortSignal.timeout; AbortSignal.timeout = (ms) => { limits.push(ms); return real.call(AbortSignal, ms); };
  try {
    const net = auditorNet({ seatsFor: () => seats, committeeFor: () => [id(9)], contractOf: () => ({ protocolVersion: 42, blockTicks: RUN_TICKS }), secret: id(1), buildBundle: async () => ({ bundle: new Uint8Array(8) }),
      check: async () => ({ replayedRunId: toHex(id(4)), replayed: { outcome: 'FAILED', score: 0 } }), decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: id(0) }), entryIdOf: (e) => e.id,
      agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((e) => ({ entryId: e.entryId, runId: e.results[0] })) }), decodeResult: (b) => ({ result: { outcome: 'DELIVERED', score: 1 }, runId: b }),
      fetcher: async (url) => {
        if (!url.includes('/objection')) return { status: 200, json: async () => ({ entries: [{ id: toHex(eid), entry: toHex(rid) + toHex(eid), results: [toHex(run)] }] }) };
        posts.push(new URL(url).host[0]);
        if (url.startsWith(seats[2])) { lastAsked(); return new Response('objected', { status: 201 }); }
        await last; return new Response('no', { status: 422 });   // the first two answer only once the last one was asked
      } });
    assert.ok(await net.entriesFor(rid)); assert.ok(await net.replay(rid, eid)); limits.length = 0;
    const took = net.object(rid, eid);
    assert.equal(await Promise.race([last.then(() => true), wait(3000).then(() => false)]), true, `asked: ${posts}`);
    assert.equal(await took, true); assert.deepEqual(posts, ['a', 'b', 'c']);
    assert.equal(limits.length, 3); assert.ok(limits.every((ms) => ms > 60000), `each post outlasts the door's own wait: ${limits}`);
  } finally { AbortSignal.timeout = real; }
});
const realTimer = setTimeout, rest = (ms) => new Promise((go) => { realTimer(go, ms); });
/** An auditor whose pass finds each round of `rounds` (closing `closeS` s from now) signed wrongly, on a clock `fast` times faster; `silent(seat, round)`: that post is never answered.
 *  `kbps`: all bodies share a line of that many KB/s; `down` [from, to] s after the first post: nothing passes, a post begun then fails after 10 s and one under way is dropped by the seat. `bodyMs`: a body takes that long.
 *  `bytes`: a bundle's size, or (round, the seat it comes from) => size; `through`: posts go by this fetch; `built`: the round of every bundle built, the pass builds one of each.
 *  Every timer runs as fast as the clock; with `lateTimers` they do not, as after a sleep of the machine. */
async function auditing({ rounds, closeS, silent, answer = () => 201, bytes = 8, fast = 100, kbps = 0, down = [-1, -1], bodyMs = 0, lateTimers = false, reads = () => true, through = null, seats = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, ok) {
  const db = openStore(':memory:');   // opened before the clock starts
  const id = (n) => new Uint8Array(32).fill(n), t0 = Date.now(), now = () => 1e12 + (Date.now() - t0) * fast, took = [], heard = [], signals = [], log = [], built = [], real = AbortSignal.timeout, keep = setInterval(() => {}, 1000);
  AbortSignal.timeout = (ms) => { const s = real.call(AbortSignal, Math.max(1, ms / fast)); signals.push(s); return s; };
  const timerWas = globalThis.setTimeout; if (!lateTimers) globalThis.setTimeout = (f, ms, ...a) => realTimer(f, (ms || 0) / fast, ...a);
  let open = 0, most = 0, lineFree = 0, leaving = 0, mostLeaving = 0;
  const isDown = () => { const s = (now() - 1e12) / 1000 - took[0].atS; return s >= down[0] && s < down[1]; };
  const dropped = async () => { await rest(10000 / fast); throw new Error('no connection'); };
  // the body as the seat's door reads it, over the shared line in pieces of 64 KiB
  const arrives = async (init) => {
    if (isDown()) await dropped();
    mostLeaving = Math.max(mostLeaving, ++leaving);
    try {
      const from = new Response(init.body).body.getReader(); let owed = 0, left = Number(init.headers['content-length']);
      for (;;) {
        const { done, value } = await from.read(); if (done) break;
        if (bodyMs) await rest(bodyMs);
        for (owed += value.length; kbps && owed >= 65536; owed -= 65536) {
          lineFree = Math.max(lineFree, now()) + 65536 / kbps; await rest((lineFree - now()) / fast);
          if (isDown()) await dropped();
          init.signal.throwIfAborted();
        }
        if ((left -= value.length) <= 0) leaving--;   // whole: the read after it only says so
      }
    } catch (e) { leaving--; throw e; }
  };
  const net = auditorNet({ seatsFor: () => seats.map((x) => `https://${x}.example`), committeeFor: () => [id(9)], contractOf: () => ({ protocolVersion: 42, blockTicks: RUN_TICKS }), secret: id(1), buildBundle: async ({ roundId, base }) => { built.push(roundId[0]); return { bundle: new Uint8Array(typeof bytes === 'function' ? bytes(roundId[0], base) : bytes) }; },
    check: async () => ({ replayedRunId: toHex(id(4)), replayed: { outcome: 'DELIVERED', score: 7 } }), decodeEntry: (b) => ({ roundId: b.subarray(0, 32), id: b.subarray(32, 64), playerPubkey: id(0) }), entryIdOf: (e) => e.id,
    agreedRunsOf: ({ entries }) => ({ ok: true, runs: entries.map((e) => ({ entryId: e.entryId, runId: e.results[0] })) }), decodeResult: (b) => ({ result: { outcome: 'FAILED', score: 0 }, runId: b }), now, log: (m) => log.push(m),
    fetcher: async (url, init) => {
      const u = new URL(url), r = u.searchParams.get('round'), n = parseInt(r.slice(0, 2), 16), seat = u.host.split('.')[0];
      if (!url.includes('/objection')) return { status: 200, json: async () => ({ entries: [{ id: toHex(id(2)), entry: r + toHex(id(2)), results: [toHex(id(3))] }] }) };
      took.push({ seat, round: n, atS: (now() - 1e12) / 1000 }); most = Math.max(most, ++open);
      try {
        if (through) return await through(url, init);
        if (reads(seat, n)) { await arrives(init); heard.push({ seat, round: n, atS: (now() - 1e12) / 1000 }); }
        if (silent(seat, n)) return await new Promise((_, no) => { init.signal.addEventListener('abort', () => no(init.signal.reason)); });
        await rest(20); return new Response('objected', { status: answer(seat, n, took.length, (now() - 1e12) / 1000) });
      } finally { open--; }
    } });
  // the owner area's count, by the real desk and the caller server.js has
  const desk = createAuditDesk({ db, now, contextFor: () => null, vrf: {}, verify: () => false }), noted = [];
  const auditor = new RoundAuditor({ selfKey: id(8), prove: () => id(1), outputOf: () => new Uint8Array(32), sign: () => new Uint8Array(64), eligibleFor: () => ({ eligible: new Map(), total: 1n }), ...net, tickOf: () => null,
    object: async (rid, eid, given) => { const took = await net.object(rid, eid, given); noted.push(took); desk.noteObjection(rid, eid, took); return took; },
    due: () => rounds.map((n) => ({ roundId: id(n), closeMs: 1e12 + closeS * 1000 + n })), now, log: (m) => log.push(m) });
  auditor.drawOf = () => ({ drawn: true, pi: id(1) });
  try { await ok({ auditor, took, heard, built, signals, desk, noted, log, most: () => most, mostLeaving: () => mostLeaving, hexOf: (n) => toHex(id(n)), atS: () => (now() - 1e12) / 1000 }); } finally { AbortSignal.timeout = real; globalThis.setTimeout = timerWas; clearInterval(keep); await auditor.stop(); }
}
test('o: two rounds signed wrongly, one silent seat, timers far behind the clock: every other seat hears both, and neither is sent twice', { timeout: 30000 }, () => auditing({ rounds: [1, 5], closeS: 180, lateTimers: true, silent: (s, n) => s === 'c' && n === 1 }, async ({ auditor, took, log, hexOf }) => {
  const did = await auditor.pass(); await rest(300); await auditor.pass();
  assert.deepEqual(took.filter((x) => x.round === 5).map((x) => x.seat), ['a', 'b', 'c', 'd', 'e', 'f', 'g']); assert.ok(took.every((x) => x.atS < 120), JSON.stringify(took));
  assert.equal(took.length, 14); assert.equal(auditor.done.has(hexOf(1)), false, 'its posts still run');
  await auditor.settled(); await auditor.pass(); assert.equal(took.length, 14);
  assert.deepEqual([auditor.done.get(hexOf(1)), auditor.done.get(hexOf(5)), did.map((x) => x.taken)], ['objected', 'objected', [true, true]]); assert.equal(log.filter((m) => /objection taken/.test(m)).length, 2);
}));
test('p: at most four posts leave at a time, and four silent seats do not keep the others from hearing it', { timeout: 30000 }, () => auditing({ rounds: [1], closeS: 6000, fast: 1, silent: (s) => 'abcd'.includes(s), reads: (s) => !'abcd'.includes(s) }, async ({ auditor, took, most }) => {
  await auditor.pass(); await rest(1000); assert.deepEqual(took.map((x) => x.seat), ['a', 'b', 'c', 'd']); assert.equal(most(), 4);
  await rest(5000); assert.deepEqual(took.map((x) => x.seat), ['a', 'b', 'c', 'd', 'e', 'f', 'g']); await auditor.stop();
}));
// q and r counted every post to the silent seat too. It has at most four to answer at a time now: more would take the node's connections to it (test D).
// Until #7788 the limit was four rounds at once with four bodies each: sixteen bodies shared a slow line and none arrived whole, and a fifth round waited for a
// place that silent seats held. What has to be few is the bodies on the line, so the limit is four of them over all rounds and no round waits for another.
test('q: at most four bodies leave at a time over all rounds, a silent seat holds no round up; closing ends them and records none as refused', { timeout: 30000 }, () => auditing({ rounds: [1, 2, 3, 4, 5], closeS: 600, fast: 10, bodyMs: 50, silent: (s) => s === 'a' }, async ({ auditor, took, hexOf, mostLeaving }) => {
  await auditor.pass(); while (took.length < 34 && auditor.now() < 1e12 + 60000) await rest(20);
  await rest(200); const to = (s) => took.filter((x) => x.seat === s).length;
  assert.deepEqual([...'abcdefg'].map(to), [4, 5, 5, 5, 5, 5, 5], 'every other seat was sent all five rounds while the first is silent, that one four at a time'); assert.equal(mostLeaving(), 4);
  const last = auditing({ rounds: [7], closeS: 600, fast: 1, seats: ['a'], silent: () => true }, async (x) => { await x.auditor.pass(); await rest(50); assert.equal(x.took.length, 1);
    assert.equal(await Promise.race([x.auditor.stop().then(() => true), rest(2000).then(() => false)]), true); assert.equal(x.auditor.done.has(hexOf(7)), false); });
  await last; await auditor.stop();
}));
test('r: a silent seat does not keep a round\'s place: twelve rounds signed wrongly are all heard long before the window ends', { timeout: 40000 }, () => auditing({ rounds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], closeS: 220, fast: 10, silent: (s) => s === 'a' }, async ({ auditor, took }) => {
  await auditor.pass(); const others = () => took.filter((x) => x.seat !== 'a'); while (others().length < 72 && auditor.now() < 1e12 + 220000) await rest(50);
  assert.equal(new Set(others().map((x) => `${x.round}/${x.seat}`)).size, 72); assert.ok(others().every((x) => x.atS < 170), 'the last at ' + Math.max(...others().map((x) => x.atS)));
  assert.equal(took.length - 72, 4, 'the silent seat has four to answer, no more'); await auditor.stop();
}));
test('s: an audit that ends just before the close sends to every seat in time, also with four silent ones', { timeout: 45000 }, () => auditing({ rounds: [1], closeS: 31, fast: 1, bytes: 4e6, silent: (s) => 'abcd'.includes(s) }, async ({ auditor, took }) => {
  await auditor.pass(); while (took.length < 7 && auditor.now() < 1e12 + 31000) await rest(20);
  assert.equal(took.length, 7); assert.ok(took.every((x) => x.atS < 31), JSON.stringify(took)); await auditor.stop();
}));
test('t: an objection every seat answers with "not now" is sent again and taken; one they refuse is not', { timeout: 30000 }, async () => {
  await auditing({ rounds: [1], closeS: 6000, silent: () => false, answer: (s, n, k) => (k <= 7 ? 503 : 201) }, async ({ auditor, took, log }) => {
    await auditor.pass(); await auditor.settled(); assert.equal(took.length, 14); assert.equal(log.filter((m) => /objection taken/.test(m)).length, 1); });
  await auditing({ rounds: [1], closeS: 6000, silent: () => false, answer: () => 422 }, async ({ auditor, took, log }) => {
    await auditor.pass(); await auditor.settled(); assert.equal(took.length, 7); assert.equal(log.filter((m) => /objection NOT taken/.test(m)).length, 1); });
});
const FOURTEEN = [...'abcdefghijklmn'], onSlowLine = (more) => ({ closeS: 540, bytes: 1e6, kbps: 250, seats: FOURTEEN, silent: () => false, ...more });
const allHeard = async ({ auditor, heard }, rounds, closeS) => {
  await auditor.pass(); while (heard.length < rounds * 14 && auditor.now() < 1e12 + closeS * 1000) await rest(20);
  const got = new Set(heard.map((x) => `${x.round}/${x.seat}`)).size; await auditor.stop(); assert.equal(got, rounds * 14, 'seats that have it whole');
};
test('u: five rounds signed wrongly on one slow line: each objection reaches all fourteen seats whole', { timeout: 30000 }, () => auditing(onSlowLine({ rounds: [1, 2, 3, 4, 5] }), (x) => allHeard(x, 5, 540)));
test('v: a line that is down for 30 s: the objection still reaches all fourteen seats', { timeout: 30000 }, () => auditing(onSlowLine({ rounds: [1], down: [20, 50] }), (x) => allHeard(x, 1, 540)));
test('w: one seat\'s verdict does not end the tries of the others', { timeout: 30000 }, async () => {
  const asked = {}; await auditing({ rounds: [1], closeS: 6000, silent: () => false, answer: (s) => { asked[s] = (asked[s] || 0) + 1; return s === 'a' || asked[s] > 2 ? 201 : 503; } }, async ({ auditor }) => {
    await auditor.pass(); await auditor.settled(); assert.deepEqual(asked, { a: 1, b: 3, c: 3, d: 3, e: 3, f: 3, g: 3 }); });
});
test('x: nothing listens for a round that is over', { timeout: 30000 }, () => auditing({ rounds: [1, 2, 3], closeS: 6000, silent: () => false }, async ({ auditor, took, signals }) => {
  await auditor.pass(); await auditor.settled(); assert.equal(took.length, 21); assert.ok(signals.length >= 21);
  assert.deepEqual([auditor.stopping.signal, ...signals].map((s) => getEventListeners(s, 'abort').length).filter(Boolean), []); assert.equal(auditor.posting.size, 0);
}));
test('y: an objection no seat answered is counted in the owner area, once, as not taken', { timeout: 30000 }, () => auditing({ rounds: [1], closeS: 180, silent: () => true }, async ({ auditor, desk, noted, took }) => {
  await auditor.pass(); await auditor.settled(); await auditor.pass(); await auditor.settled(); assert.ok(took.length >= 7);
  assert.deepEqual(noted, [false]); assert.equal(desk.ownWork(auditor.selfKey).objections, 1);
}));
// a bundle was kept until every seat gave its verdict: with 96 MB of them, one seat that gives none kept every later round unsent (kanban #7788)
const TWENTY = Array.from({ length: 20 }, (_, i) => i + 1), full = (more) => auditing({ rounds: TWENTY, closeS: 240, fast: 10, bytes: 8e6, ...more }, async ({ auditor, took, heard, built }) => {
  const others = () => new Set(heard.filter((x) => x.seat !== 'a').map((x) => `${x.round}/${x.seat}`)).size;
  await auditor.pass(); while (others() < 120 && auditor.now() < 1e12 + 240000) await rest(20);
  assert.equal(others(), 120, 'twenty rounds at the six other seats'); assert.ok(built.length - 20 <= took.length, `${built.length - 20} bundles built for ${took.length} bodies`);
  await auditor.stop();
});
test('A: twenty large objections and one seat that always says "not now": all are heard by every other seat', { timeout: 45000 }, () => full({ silent: () => false, answer: (s) => (s === 'a' ? 503 : 201) }));
test('B: twenty large objections and one seat that never reads: all are heard by every other seat', { timeout: 45000 }, () => full({ silent: (s) => s === 'a', reads: (s) => s !== 'a' }));
test('E: a bundle larger than a seat\'s door takes is not sent, said once with its size, and keeps no other back', { timeout: 30000 }, () => auditing({ rounds: [1, 2, 3, 4, 5, 6], closeS: 120, silent: () => false, bytes: (n) => (n < 6 ? BODY_MOST + 1 : BODY_MOST) }, async ({ auditor, took, heard, log, noted }) => {
  await auditor.pass(); await auditor.settled(); assert.deepEqual(took.map((x) => x.round), Array(7).fill(6)); assert.equal(heard.length, 7);
  assert.equal(log.filter((m) => m.includes(`${BODY_MOST + 1} bytes`)).length, 5); assert.equal(noted.filter((x) => !x).length, 5);
}));
// the wait doubled past the window's end and was cut there, with no try after it (kanban #7788)
test('C: a seat that is back 20 s before the end gets the objection whole, at one last try', { timeout: 30000 }, () => auditing({ rounds: [1], closeS: 180, fast: 20, bytes: 1e6, kbps: 500, silent: () => false, answer: (s, n, k, atS) => (s === 'a' && atS < 165 ? 503 : 201) }, async ({ auditor, took, heard, noted }) => {
  await auditor.pass(); await auditor.settled(); const last = heard.filter((x) => x.seat === 'a').pop().atS, before = took.filter((x) => x.seat === 'a').at(-2).atS;
  assert.ok(before < 165, `the try before it at ${before}`); assert.ok(last > 165 && last < 182, `there at ${last}`); assert.deepEqual(noted, [true]); assert.equal(took.filter((x) => x.seat !== 'a').length, 6);
}));
test('D: nine rounds to one seat that holds its answers, by the node\'s own fetch: another read there goes on, and all nine arrive', { timeout: 30000 }, async () => {
  const held = [], whole = []; let hold = true;
  const server = createServer((req, res) => { if (req.method === 'GET') return res.end('read'); let n = 0; req.on('data', (d) => { n += d.length; }).on('end', () => { whole.push(n); const say = () => { res.statusCode = 201; res.end('objected'); }; if (hold) held.push(say); else say(); }); });
  await new Promise((go) => { server.listen(0, '127.0.0.1', go); });
  const at = `http://127.0.0.1:${server.address().port}`, fetcher = cappedFetch(fetch, { reportMs: 0 });
  try {
    await auditing({ rounds: [1, 2, 3, 4, 5, 6, 7, 8, 9], closeS: 600, fast: 1, seats: ['a'], bytes: 2e5, silent: () => false, through: (url, init) => fetcher(at + url.slice(url.indexOf('/objection')), init) }, async ({ auditor, noted }) => {
      await auditor.pass(); await rest(1500);
      const read = await Promise.race([fetcher(`${at}/health`).then((r) => r.text()), rest(3000).then(() => 'waits')]), n = whole.length;
      hold = false; for (const say of held) say();
      assert.equal(read, 'read'); assert.equal(n, 4); await auditor.settled(); assert.deepEqual(whole, Array(9).fill(2e5)); assert.deepEqual(noted, Array(9).fill(true));
    });
  } finally { server.closeAllConnections(); await new Promise((go) => { server.close(go); }); }
});
for (const [name, given, ok] of CASES) test(name, { timeout: STOP_MS }, async () => ok(await posted(given)));

// NOT YET IS NOT NO (kanban #7788): the door says 503 while this seat cannot judge an objection yet, so the auditor sends it again, and holds nothing for it
const WIN_AS_LOSS = { cut: 3, holds: 0, signs: LOSS };
const notYet = (r, why) => { assert.equal(r.status, 503, r.said); assert.match(r.said, why); }, no = (r, why) => { assert.equal(r.status, 422, r.said); assert.match(r.said, why); };
const EARLY = [
  ['F1: no result of the committee here yet: 503, nothing held; the result arrives and the same bytes are taken', WIN_AS_LOSS, async ({ d, post, held, results, rows }) => {
    notYet(await post(), /no signed result/); assert.equal(held.length, 0); assert.equal(rows(), 0); assert.equal(d.verifier.objectionReplayCount, 0, 'no replay');
    results(); const r = await post(); assert.equal(r.status, 201, r.said); assert.equal(rows(), 1); }],
  ['F2: the beacon is missing: 503, the entry is not held; it is there and the same bytes are taken', WIN_AS_LOSS, async ({ d, post, beacon, results, rows, stand }) => {
    results(); beacon(false); notYet(await post(), /no beacon/); assert.equal(stand(), 'PROVISIONALLY_FINAL'); assert.equal(d.verifier.objectionReplayCount, 0); assert.equal(rows(), 0);
    beacon(true); const r = await post(); assert.equal(r.status, 201, r.said); }],
  ['F2c: the core did not load this time: 503; it loads and the same bytes are taken', WIN_AS_LOSS, async ({ d, c, post, results }) => {
    results(); const all = d.verifier.plugins, id = toHex(c.gameId), was = all.get(id);
    d.verifier.plugins = new Map([[id, { ...was, kept: { unloaded: true }, cores: new Map([['00', null]]) }]]); notYet(await post(), /no core/);
    d.verifier.plugins = all; const r = await post(); assert.equal(r.status, 201, r.said); }],
  ['F3: a game this node does not host: 422, as before', WIN_AS_LOSS, async ({ d, post, results }) => { results(); d.verifier.plugins = new Map(); no(await post(), /no core/); }],
  ['F4: after final_after with no result here: 422, as before', WIN_AS_LOSS, async ({ post, win }) => { skipTo(Number(win.finalAfterMs) + 10); no(await post(), /no signed result/); }],
  ['F4b: after final_after with no beacon here: 422, as before', WIN_AS_LOSS, async ({ post, win, results, postings, beacon }) => { results(); postings(); beacon(false); skipTo(Number(win.finalAfterMs) + 10); no(await post(), /no beacon/); }],
  ['F5: an honest entry named in an early objection is never held, and is FINAL at the same moment as without it', { cut: 1, holds: 0 }, async (x) => {
    const { d, rid, eid, others, post, held, run, win, results, postings, stand } = x;
    for (let i = 0; i < 3; i++) { notYet(await post(), /no signed result/); assert.equal(stand(), 'null'); }
    assert.equal(held.length, 0, 'no pending row was ever written'); results();
    postings();
    const at = Number(win.finalAfterMs); assert.deepEqual([stand(), stand(at - 1), stand(at)], ['PROVISIONALLY_FINAL', 'PROVISIONALLY_FINAL', 'PROVISIONALLY_FINAL signable']);
    skipTo(at + 10); assert.equal(stand(), 'PROVISIONALLY_FINAL signable');
    for (const o of others) { const f = { roundId: rid, entryId: eid, runId: runId(run), signerPubkey: o.pk, signedAtMs: BigInt(testNow()) }; d.round.putFinalSig(rid, eid, f, signFinalSig(f, (m) => schnorr.sign(m, o.sk)), null); }
    assert.equal(stand(), 'FINAL'); }],
  ['F6: no quorum: 503 while the re-run can still agree, 409 once it is decided', { cut: 3, holds: 3, signs: LOSS }, async ({ post, win, stand }) => {
    skipTo(Number(win.finalAfterMs) + 1000); assert.equal(stand(), 'SUSPENDED'); notYet(await post(), /no agreed run/);
    skipTo(Number(win.rerunDeadlineMs) + 1000); const r = await post(); assert.match(stand(), /^(VOID|FORFEIT)$/); assert.equal(r.status, 409, r.said); }],
];
for (const [name, given, early] of EARLY) test(name, { timeout: STOP_MS }, () => posted({ ...given, early }));

// WHAT THE AUDITOR SENDS IS WHAT IT CHECKED (kanban #7788): an auditor's node with this seat's real check and the real bundle builder, seven seats a to g that hand
// out the run, and this seat's real door behind each post. `hands(seat, n, x)`: { transcript, receipts } the seat gives the n-th time (1: at the audit), null: the honest ones;
// { dead }: no answer, { drip }: a byte a second. `closeIn`: ms until the round closes, `seats`: their letters, `voter`: the letter whose node key one answers with.
const drip = (signal) => new Response(new ReadableStream({ start(c) { const t = setInterval(() => c.enqueue(new Uint8Array(1)), 1000), end = () => { clearInterval(t); c.error(signal.reason); };
  if (signal.aborted) end(); else signal.addEventListener('abort', end, { once: true }); } }));
// `own`: the auditor is a node of its own that holds the round and nothing of the run, as a drawn auditor is; else this seat's check, which holds the run's marks.
const auditorAt = (hands, ok, { beacon = true, closeIn = null, seats = 'abcdefg', voter = null, own = false, line = null, twice = null } = {}) => async (x) => {
  const node = own ? await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, randomnessFor: (q) => ({ ...opts.randomnessFor(q), hash: BEACON }), finality: { everyMs: 100000 } }) : null;
  try {
  if (node) { node.round.open(x.c); assert.equal(node.round.entriesOf(x.rid).length, 0); }
  x.results(); if (!beacon) x.beacon(false);
  const asks = [], answers = [], log = [], given = {}, honest = { transcript: x.canonical, receipts: cat(x.receipts.flat()) }; let checks = 0, sent = 0;
  const net = auditorNet({ seatsFor: () => [...seats].map((s) => `https://${s}.example`),
    ...(voter ? { votersFor: async (_r, urls) => urls.map((u) => toHex(x.d.round.signerNodes(x.rid)['abcdefg'.indexOf(voter(new URL(u).host[0]))])) } : {}), committeeFor: () => x.d.round.signerNodes(x.rid), contractOf: () => x.c, secret: rand(32), buildBundle: buildObjectionBundle,
    check: (...a) => { checks++; return (node || x.d).verifier.checkObjection(...a); }, decodeEntry: () => x.entry, entryIdOf: () => x.eid,
    agreedRunsOf: () => ({ ok: true, runs: [{ entryId: x.eid, runId: runId(x.run) }] }), decodeResult: () => ({ result: x.run, runId: runId(x.run) }), now: testNow, log: (m) => log.push(m),
    fetcher: async (url, init) => { const u = new URL(url), seat = u.host[0];
      if (u.pathname === '/audit-run') return { status: 200, json: async () => ({ entries: [{ id: toHex(x.eid), entry: '00', results: ['00'] }] }) };
      if (u.pathname === '/objection') { const body = new Uint8Array(await new Response(init.body).arrayBuffer()), r = await x.post(body); sent = decodeObjectionBundle(body).transcript.length; answers.push(r.status); return new Response(r.said, { status: r.status }); }
      asks.push(seat + u.pathname); if (u.pathname === '/canonical') given[seat] = (given[seat] || 0) + 1;
      const h = { ...honest, ...hands(seat, given[seat], x) }; if (h.dead) throw new Error('no answer'); if (h.drip) return drip(init.signal); if (h.none) return new Response('none', { status: 404 });
      const body = u.pathname === '/canonical' ? h.transcript : h.receipts; return line ? line(body, init.signal, x) : new Response(body); } });
  assert.ok(await net.entriesFor(x.rid), log.join('\n'));
  if (twice) { const none = await net.replay(x.rid, x.eid); await twice({ none, asks: [...asks], log }); asks.length = 0; checks = 0; }
  const fromMs = Date.now(), run = await net.replay(x.rid, x.eid), audited = { checks, asks: asks.length }, differs = run && toHex(run) !== toHex(runId(x.run));
  const took = differs && await net.object(x.rid, x.eid, { closeMs: closeIn === null ? Number(x.win.finalAfterMs) : testNow() + closeIn });
  const got = { run: differs, took, sent, ms: Date.now() - fromMs, answers, checks, asks, audited, log }; console.log('  FACTS auditor:', JSON.stringify({ ...got, log: log.map((m) => m.slice(0, 150)) }));
  await ok(got, x);
  } finally { if (node) await node.close(); }
};
const HEARD = (g) => { assert.equal(g.run, true); assert.equal(g.took, true); assert.equal(g.answers.length, 7); assert.ok(g.answers.every((s) => s === 201 || s === 200), `${g.answers}`); };
// the run with its last mark left out and the batch under it kept: no true beginning of it, and another run
const forked = (x) => { const t = decodeTranscript(x.canonical); return { transcript: encodeTranscript({ ...t, marks: t.marks.slice(0, -1) }) }; };
// the whole run and one mark more with one receipt, as the player and one seat can make it
const longer = (x) => x.longer;
/** Every read's bytes over one line of `rate` bytes a second, shared by those under way. */
// its bytes come by the time that passed, not by the number of ticks: a busy machine makes the ticks late, not the line slower (kanban #8422)
const slowLine = (rate) => { let n = 0; return (body, signal) => { let at = 0, t = null, last = Date.now(); n++; const end = () => { if (t) { clearInterval(t); t = null; n--; } };
  return new Response(new ReadableStream({ start(c) { t = setInterval(() => { const now = Date.now(), to = Math.min(body.length, at + Math.ceil(rate * (now - last) / 1000 / n)); last = now; c.enqueue(body.slice(at, to)); at = to; if (at === body.length) { end(); c.close(); } }, 100);
    signal?.addEventListener('abort', () => { if (t) { end(); c.error(signal.reason); } }, { once: true }); } })); }; };
const AS_SIGNED = (g) => { assert.equal(g.run, false); assert.deepEqual(g.answers, []); };
const AUDITOR = [
  ['H1: a seat hands the run at the audit and a piece of it when the objection is built: the seats get the run from the next one', auditorAt((s, n, x) => (s === 'a' && n > 1 ? { transcript: x.piece } : null), (g) => { HEARD(g); assert.equal(g.checks, 2); })],
  ['H2: the first seat\'s bytes never replay: the entry is replayed from the next one, and objected to', auditorAt((s, n, x) => (s === 'a' ? { transcript: x.canonical.slice(0, -1) } : null), (g) => { HEARD(g); assert.deepEqual(g.audited, { checks: 2, asks: 10 }); })],
  ['H3: honest seats: one check, five of seven seats asked at the audit since the run is not the signed one, and one bundle read for the objection', auditorAt(() => null, (g) => { HEARD(g); assert.equal(g.checks, 1); assert.equal(g.audited.asks, 10); assert.deepEqual(g.asks.slice(0, 2), ['a/canonical', 'a/receipts']); assert.deepEqual(g.asks.slice(10), ['a/canonical', 'a/receipts']); })],
  ['H4: the same run with one more receipt in another order is used after one check', auditorAt((s, n, x) => (n > 1 ? { receipts: cat([x.signReceipt(x.others[5]), ...x.receipts.flat().reverse()]) } : null), (g) => { HEARD(g); assert.equal(g.checks, 2); assert.equal(g.asks.length, 12); })],
  ['H5: a node that cannot judge yet checks once and asks no other seat', auditorAt(() => null, (g) => { assert.equal(g.run, null); assert.deepEqual(g.audited, { checks: 1, asks: 2 }); assert.match(g.log.at(-1), /not replayed - replay: no beacon/); }, { beacon: false })],
  ['H6: no seat hands the run when the objection is built: nothing is sent, and it is built again later', auditorAt((s, n, x) => (n === ('fg'.includes(s) ? 1 : 2) ? { transcript: x.piece } : null), (g) => { HEARD(g); assert.equal(g.checks, 2, 'the same piece from seven seats is checked once'); assert.equal(g.asks.length, 26); })],
];
// THE WHOLE RUN COUNTS, NOT A BEGINNING OF IT (kanban #7829); `signs` null: the signed result is right
const piece = (s, n, x) => (s === 'a' ? { transcript: x.piece } : null);
const WHOLE = [
  ['W-A: a wrong result, the first seat hands a true beginning: the objection is over the whole run and is taken', LOSS, auditorAt(piece, (g) => { HEARD(g); assert.deepEqual(g.audited, { checks: 2, asks: 10 }); assert.equal(g.checks, 2); assert.equal(g.asks[10], 'b/canonical', 'the seat that handed the beginning is asked last'); }, { own: true })],
  ['W-B: as W-A, and that seat hands nothing when the objection is built', LOSS, auditorAt((s, n, x) => (s === 'a' && n > 1 ? { dead: true } : piece(s, n, x)), HEARD, { own: true, closeIn: 15000 })],
  ['W-C: a right result, the first seat hands a true beginning: the run is as signed', null, auditorAt(piece, (g) => { AS_SIGNED(g); assert.equal(g.checks, 2); }, { own: true })],
  ['W-D: a right result and honest seats: one bundle, one check', null, auditorAt(() => null, (g) => { AS_SIGNED(g); assert.deepEqual(g.asks, ['a/canonical', 'a/receipts']); assert.equal(g.checks, 1); }, { own: true })],
  ['W-E: only one seat answers, with a beginning: not decided, nothing is sent', LOSS, auditorAt((s, n, x) => (s === 'a' ? { transcript: x.piece } : { dead: true }), (g) => { assert.equal(g.run, null); assert.deepEqual(g.answers, []); assert.equal(g.checks, 1); }, { own: true })],
  ['W-F: a seat with its receipts in another order counts for the same run', LOSS, auditorAt((s, n, x) => (s === 'b' ? { receipts: cat(x.receipts.flat().reverse()) } : piece(s, n, x)), (g) => { HEARD(g); assert.equal(g.audited.checks, 2); assert.ok(g.checks <= 3); }, { own: true })],
  ['W-G: a wrong result, the first seat hands a run that is no beginning: the one most seats hand counts', LOSS, auditorAt((s, n, x) => (s === 'a' ? forked(x) : null), (g) => { HEARD(g); assert.equal(g.audited.checks, 2); assert.equal(g.asks[g.audited.asks], 'b/canonical'); }, { own: true })],
  ['W-G2: as W-G at seven addresses of one node: they are one vote', LOSS, auditorAt((s, n, x) => ('ahijklm'.includes(s) ? forked(x) : null), (g) => { assert.equal(g.took, true); assert.equal(g.audited.checks, 2); assert.ok(g.answers.every((s) => s === 201 || s === 200), `${g.answers}`); assert.equal(g.asks[g.audited.asks], 'b/canonical'); },
    { own: true, seats: 'ahijklmbcdefg', voter: (s) => ('hijklm'.includes(s) ? 'a' : s) })],
  ['W-I: the first seat hands a beginning, the second a byte a second: the objection still goes out in time', LOSS, auditorAt((s, n, x) => (s === 'b' ? { drip: true } : piece(s, n, x)), (g) => { HEARD(g); assert.ok(!g.asks.slice(g.audited.asks).some((a) => a.startsWith('b')), 'the slow seat is not asked again'); }, { own: true, closeIn: 20000 })],
  // a run the player and one seat made longer beats nothing; what more seats hand out than can be dishonest does
  ['K1: a right result, the first seat hands the run made longer: as signed', null, auditorAt((s, n, x) => (s === 'a' ? longer(x) : null), (g) => { AS_SIGNED(g); assert.deepEqual(g.audited, { checks: 2, asks: 12 }); }, { own: true })],
  ['K2: a wrong result, the first seat hands the run made longer: the objection is over the honest run', LOSS, auditorAt((s, n, x) => (s === 'a' ? longer(x) : null), (g, x) => { HEARD(g); assert.equal(g.sent, x.canonical.length); assert.equal(g.audited.checks, 2); assert.equal(g.asks[12], 'b/canonical'); }, { own: true })],
  ['K3: a wrong result, the seventh seat hands the run made longer: the objection is over the honest run', LOSS, auditorAt((s, n, x) => (s === 'g' ? longer(x) : null), (g, x) => { HEARD(g); assert.equal(g.sent, x.canonical.length); }, { own: true })],
  ['K4: a right result over the whole run, the first seat a beginning, the seventh the run made longer: as signed', null, auditorAt((s, n, x) => (s === 'g' ? longer(x) : piece(s, n, x)), AS_SIGNED, { own: true })],
  ['L: a right result, the first seat hands a beginning and six reads fail: not decided, nobody is put last; then they answer: as signed', null, (x) => { let down = true; return auditorAt((s, n, y) => (s === 'a' ? piece(s, n, y) : down ? { dead: true } : null), (g) => { AS_SIGNED(g); assert.deepEqual(g.asks.slice(0, 4), ['a/canonical', 'a/receipts', 'b/canonical', 'b/receipts'], 'the order is as before'); },
    { own: true, twice: ({ none, log }) => { down = false; assert.equal(none, null); assert.match(log.at(-1), /6 not heard/); } })(x); }],
  ['M: a wrong result, two seats still hold the run and five refuse: the objection goes out', LOSS, auditorAt((s) => ('cf'.includes(s) ? null : { none: true }), (g) => { HEARD(g); assert.equal(g.audited.checks, 1); }, { own: true })],
  ['P: as M, and one seat is not heard: it does not hold the objection back', LOSS, auditorAt((s) => ('cf'.includes(s) ? null : s === 'b' ? { dead: true } : { none: true }), (g) => { HEARD(g); assert.equal(g.audited.checks, 1); }, { own: true })],
  ['O1: a right result, two seats, one of them first, hand the same run made longer: as signed', null, auditorAt((s, n, x) => ('ad'.includes(s) ? longer(x) : null), (g) => { AS_SIGNED(g); assert.equal(g.audited.checks, 2); }, { own: true })],
  ['O2: a wrong result, two seats, one of them first, hand the same run made longer: the objection is over the honest run', LOSS, auditorAt((s, n, x) => ('ab'.includes(s) ? longer(x) : null), (g, x) => { HEARD(g); assert.equal(g.sent, x.canonical.length); assert.equal(g.asks.find((a, i) => i >= g.audited.asks), 'c/canonical'); }, { own: true })],
  // a line that gives all reads together one bundle in 6.8 s, as 300 KB/s does with 2 MB
  ...[['N1: a slow line, the first seat hands a beginning', ''], ['N2: as N1, and one seat hands a byte a second', 'b'], ['N3: as N1, and two seats hand a byte a second', 'bc']].map(([name, slow]) => [`${name}: as signed`, null, (x) =>
    auditorAt((s, n, y) => (slow.includes(s) ? { drip: true } : piece(s, n, y)), (g) => { AS_SIGNED(g); assert.equal(g.checks, 2); assert.equal(new Set(g.asks).size, g.asks.length, `a seat asked twice: ${g.asks}`); }, { own: true, line: slowLine((x.canonical.length + cat(x.receipts.flat()).length) / 6.8) })(x)]),
];
for (const [name, signs, early] of [...AUDITOR.map(([n, e]) => [n, LOSS, e]), ...WHOLE]) test(name, { timeout: STOP_MS }, () => posted({ ran: 3, cut: 3, holds: 3, signs, early, ...(/^[KO]/.test(name) ? { over: 2, cut: 2, holds: 2 } : {}) }));
