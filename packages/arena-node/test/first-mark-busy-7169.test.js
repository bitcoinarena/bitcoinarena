// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// g6s0x0-race-play-1: A FIRST MARK HANDED ON WHILE THE PEER'S BODY BUDGET IS FULL IS KEPT AS "UP AND REFUSED" (gap in #2411 / #2527 / #4757).
//
// Seat A takes the player's first mark and hands it on once (forwardFirstMark). A peer whose shared body budget is full at that moment answers
// 503 "this node holds as many unfinished bodies as it takes; try again" before it has read the mark. A keeps that answer as 'refused' - the
// word §13C reads as "a signer node that was up refused the on-time first mark" - and, unlike "stake not seen" (#2527), never offers it again.
// A player who sent his first mark to A only and held the peer's budget for that second gets VOID (stake and fee lock back) for a run he
// walked away from. The budget is free again right after, for the whole rest of the round.
// SAFE: a peer that said "busy, try again" is offered the mark again, takes it, and the walk-away ends as the control does - never VOID.
import { testNow, skipTo, holdClock, releaseClock } from './test-clock.js';
import { request } from 'node:http';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { test } from 'node:test';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { bodiesHeld, BODY_MOST, BODY_BUDGET } from '../src/body-read.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { resultFinality } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { b32, rand, RANDOMNESS, STAKE, WINDOW_MS, WINNER, GENESIS_HASH, playFor, warmPlay, contractFor, say, secretScalar, opts, wait, presentDay, loaded, bedFrom } from './window-fixture.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';
import { STAKE_NOT_SEEN } from '../../arena-protocol/src/constants.js';
import { untilEverySeatHolds } from './lock-round-fixture.js';

const curve = { ...feldmanGroup, tweakPoint };
const until = async (fn, ms = 20000) => { for (let t = Date.now(); Date.now() - t < ms; await wait(100)) if (await fn()) return true; return false; };

// two seats, 2 of 2, on one bonded chain (one-signer-node-refused.test.js)
async function seats(endIn) {
  holdClock();   // the round cannot end while the machine is slow (kanban #8397); it runs on once the peer has answered, or at the close
  const slot = bondedChainSlot(lockPort());
  const port = slot.port;
  const mk = () => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, stakeLocks: port, poolCurve: curve, finality: { everyMs: 100 }, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  let a, b;
  const close = async () => { releaseClock(); for (const d of [a, b]) if (d) try { await d.close(); } catch { /* down */ } };
  try {
    a = await mk(); b = await mk();
    for (const [d, o] of [[a, b], [b, a]]) { const there = [`http://127.0.0.1:${o.port}`]; d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const base = { ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, startDeadlineTicks: undefined };
    const drafted = presentDay(base, testNow() + endIn);
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot, { endpoints: [a, b].map((d) => `ws://127.0.0.1:${d.port}`) }).censusRoot };
    const rid = roundId(c);
    for (const d of [a, b]) {
      assert.equal((await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) })).status, 201, 'setup: the round');
      assumeAssigned(d.round, rid, c.nodes);
    }
    await untilEverySeatHolds([a, b], (d) => d.dkg.signerNodeFor(c.nodes), async () => { for (const d of [a, b]) await d.dkg.run(c.nodes); }, 'the round\'s claim key');
    return { a, b, c, rid, port, randomness: slot.randomnessFor({ contract: c }).hash, claimPk: a.dkg.signerNodeFor(c.nodes).pool.groupPublicKey, close };
  } catch (e) { await close(); throw e; }
}

// a paid entry, its locks seen at BOTH seats; one batch of 60 ticks and the first mark at 60
async function join(w) {
  await warmPlay(WINNER, w.randomness);
  const play = playFor(WINNER, w.randomness);
  const session = ed25519.utils.randomSecretKey(), preimage = secretScalar(), e = rand(32);
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: WINNER.key,
    ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: [scalarFrom32(rand(32)) % FIELD], needed: 2, curve: feldmanGroup });
  const outpoint = { txid: rand(32), outIdx: 0n }, feeOutpoint = { txid: rand(32), outIdx: 1n }, feeSecret = rand(32);
  const entry = { roundId: w.rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: sha256(preimage), stakeMsat: STAKE, feeMsat: entryFeeMsat(STAKE), donationMsat: 0n,
    joinTick: 0, worldSecret: play.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a) };
  const eid = entryId(entry);
  const common = { claimPk: w.claimPk, refundPk: refundKeyOf(WINNER.key), expiration: w.port.height + 200 };
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), ...common };
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, ...common };
  await w.port.put(outpoint, fields); await w.port.put(feeOutpoint, feeFields);
  for (const d of [w.a, w.b]) {
    const post = async (path, body) => assert.equal((await fetch(`http://127.0.0.1:${d.port}${path}`, { method: 'POST', body })).status, 201, `setup: ${path}`);
    await post('/handout', encodeHandout(dealt.handout));
    await post('/entry', encodeEntryContract(entry));
    await post(`/lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(fields)));
    await post(`/fee-lock?entry=${toHex(eid)}`, JSON.stringify(lockFieldsToJson(feeFields)));
  }
  const st = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
  for (let t = 0; t < 60; t++) step(st, ...play.words(t));
  const batch = { roundId: w.rid, entryId: eid, previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: 60 }, (_, t) => play.words(t)), liquidations: [], loads: bedFrom(0) };
  const mark = { roundId: w.rid, entryId: eid, tick: 60, stateHash: Uint8Array.from(Buffer.from(stateHash(st), 'hex')), inputChainHash: batchId(batch), previousHash: NO_PREVIOUS };
  return { eid, markId: checkpointId(mark), batch: signedBatchOf(batch, (id) => ed25519.sign(id, session)), mark: joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session)) };
}

// THE STRANGER'S PART: unfinished POST bodies from four addresses (as the seat's own proxy names them) that fill the budget and its reserve
async function fillBodies(port) {
  const reqs = [];
  const open = (from, bytes) => {
    const r = request({ host: '127.0.0.1', port, path: '/first-mark', method: 'POST', agent: false, headers: { 'x-forwarded-for': from, 'transfer-encoding': 'chunked' } });
    r.on('error', () => {}); r.on('response', (x) => x.resume());
    r.write(Buffer.alloc(bytes, 0x20)); reqs.push(r);
  };
  for (const from of ['203.0.113.1', '203.0.113.1', '203.0.113.2', '203.0.113.2']) open(from, BODY_MOST);
  await until(() => bodiesHeld() >= BODY_BUDGET, 15000);
  const main = bodiesHeld();
  for (let i = 0; i < 64; i++) open(i < 32 ? '203.0.113.3' : '203.0.113.4', 64 * 1024);
  await until(() => bodiesHeld() >= BODY_BUDGET + 4 * 1024 * 1024, 5000);
  return { main, held: bodiesHeld(), release: async () => { for (const r of reqs) r.destroy(); await until(() => bodiesHeld() === 0, 5000); return bodiesHeld(); } };
}

async function walkAway({ full }) {
  const w = await seats(20000);
  try {
    const run = await join(w);
    assert.equal(!!w.b.round.stakeSeen(run.eid), true, 'setup: B has seen the stake');
    assert.equal(String(await say(w.a.port, run.batch)), '60', 'setup: A takes the batch');
    const fill = full ? await fillBodies(w.b.port) : null;
    const receipt = await say(w.a.port, run.mark);                         // the first mark, to A only; the player sends nothing more
    assert.ok(receipt instanceof Uint8Array, `setup: A receipts the first mark: ${receipt}`);
    await until(() => Object.keys(w.a.round.firstMarkOffers(run.eid)).length > 0, 8000);
    const firstAnswer = Object.values(w.a.round.firstMarkOffers(run.eid));
    const heldAfterRelease = fill ? await fill.release() : 0;
    // the round stays open and B is free: time for an offer again (a refusal for an unseen stake is offered again within seconds, #2527)
    await until(() => Object.values(w.a.round.firstMarkOffers(run.eid)).includes('receipted'), 9000);
    const lastAnswer = Object.values(w.a.round.firstMarkOffers(run.eid));
    const stillOpen = testNow() < Number(roundEndMs(w.c));
    releaseClock();
    await Promise.all([say(w.a.port, `close ${toHex(w.rid)}`), say(w.b.port, `close ${toHex(w.rid)}`)]);
    await until(() => [w.a, w.b].every((d) => d.round.results(w.rid, run.eid).length >= 2 && d.round.postings(w.rid, run.eid).length >= 2), 10000);
    skipTo(Number(roundEndMs(w.c)) + 605000 + 100);                        // past the result window
    await until(() => [w.a, w.b].every((d) => d.round.noQuorum(run.eid) || ['FINAL', 'FORFEIT'].includes(resultFinality(d.round, w.rid, run.eid).state)), 20000);
    await wait(300);
    const at = (d) => { const nq = d.round.noQuorum(run.eid);
      return { holdsMark: d.round.holdsMark(run.markId), noQuorum: nq ? nq.outcome : null, why: nq ? nq.why : null, finality: resultFinality(d.round, w.rid, run.eid).state,
        results: [...new Set(d.round.results(w.rid, run.eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))] }; };
    const out = { full, budget: fill && { main: fill.main, held: fill.held, heldAfterRelease }, firstAnswer, lastAnswer, stillOpen, a: at(w.a), b: at(w.b) };
    console.log('  FACTS g6s0x0-race-play-1:', JSON.stringify(out));
    return out;
  } finally { await w.close(); }
}

test('g6s0x0-race-play-1 control: the first mark goes to A only and the player walks away - B takes the forward, the run is signed, no VOID', { timeout: 80000 }, async () => {
  const r = await walkAway({ full: false });
  assert.deepEqual(r.firstAnswer, ['receipted']);
  for (const s of ['a', 'b']) { assert.equal(r[s].noQuorum, null, s); assert.equal(r[s].finality, 'FINAL', s); assert.equal(r[s].results.length, 1, s); }
});

test('g6s0x0-race-play-1: the same walk-away while B\'s body budget is full for the moment of the forward is no "up and refused" - never a VOID refund', { timeout: 90000 }, async () => {
  const r = await walkAway({ full: true });
  assert.equal(r.budget.heldAfterRelease, 0, 'setup: the budget is free again');
  assert.equal(r.stillOpen, true, 'setup: the round was still open long after');
  for (const s of ['a', 'b'])
    assert.notEqual(r[s].noQuorum, 'VOID', `${s} wrote VOID (stake back) for a walk-away because B answered the one forward "busy, try again": ${JSON.stringify(r)}`);
});

// A PEER KEPT FULL AND THEN WITHOUT THE STAKE (kanban #7169, second critic): "busy" and "stake not seen" are offered again so many times each. One count for
// both had used up the second's by the time the peer was free: its "stake not seen" stayed 'refused', and the walk-away was VOID.
const busy = [503, 'this node holds as many unfinished bodies as it takes; try again'], unseen = [409, STAKE_NOT_SEEN];
for (const [name, script] of Object.entries({ 'busy six times, then sees no stake twice': [...Array(6).fill(busy), unseen, unseen], 'sees no stake four times, is busy five times, sees none once': [...Array(4).fill(unseen), ...Array(5).fill(busy), unseen] }))
  test(`a peer that ${name} is offered the first mark until it takes it`, { timeout: 100000 }, async () => {
    const w = await seats(20000), real = { fetch: globalThis.fetch, setTimeout: globalThis.setTimeout }, door = `http://127.0.0.1:${w.b.port}/first-mark`, waits = [];
    let n = 0;
    try {
      const run = await join(w);
      assert.equal(String(await say(w.a.port, run.batch)), '60', 'setup: A takes the batch');
      globalThis.fetch = async (url, o) => {
        if (String(url) !== door || n++ >= script.length) return real.fetch(url, o);
        const [status, why] = script[n - 1];
        return new Response(JSON.stringify({ ok: false, why }), { status });
      };
      // the waits between two offers (2.5 s, doubling, a minute at most) are cut to a hundredth
      globalThis.setTimeout = (fn, ms, ...a) => { if (n && n <= script.length && [2500, 5000, 10000, 20000, 40000, 60000].includes(ms)) { waits.push(ms); ms /= 100; } return real.setTimeout(fn, ms, ...a); };
      assert.ok(await say(w.a.port, run.mark) instanceof Uint8Array, 'setup: A receipts the first mark');   // to A only; the player sends nothing more
      const said = () => Object.values(w.a.round.firstMarkOffers(run.eid));
      await until(() => said().includes('receipted'), 15000);
      console.log('  FACTS', JSON.stringify({ offers: n, waits, said: said() }));
      assert.deepEqual(said(), ['receipted'], `offered ${n} times; the peer takes it at offer ${script.length + 1}`);
      assert.equal(n, script.length + 1);
    } finally { Object.assign(globalThis, real); await w.close(); }
  });
