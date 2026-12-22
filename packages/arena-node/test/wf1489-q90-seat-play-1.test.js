// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf1489 q90-seat-play-1 (attacker: ONE malicious seat of the committee).
//
// From protocol 2026.0.39 a stake a seat sees held only after the entry's start deadline makes the entry ENTRY_VOID there
// (round.js #lateStakeVoid, kanban #3704) - no fault of the player - and every mark is refused ("this signer node holds the
// entry ENTRY_VOID"). The honest client then holds no receipt of its first mark (witnessed 0, so no pendingLink), its head
// stays NO_PREVIOUS, and its next mark is ANOTHER first mark (client.js mark()/markNow: previousHash = this.head). Neither is
// ever carried. The designed end is §13C's VOID: stake and fee lock back to the player.
//
// One malicious committee seat that was sent both marks answers GET /equivocation with the pair. verify.js #equivocationProven
// takes a pulled pair of first marks as proof with no check that either was ever carried (unlike a later-parent pair, RULED
// 2026-10-05 (b)), so the honest seat's #noQuorum writes FORFEIT instead of VOID: the honest player's stake is claimed.
//
// SAFE BEHAVIOUR asserted: two first marks that every seat refused - none carried - are not §13B's proof; the honest seat
// ends the late-stake entry VOID whatever one peer's /equivocation says.
import http from 'node:http';
import { testNow, skipTo } from './test-clock.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { CLOCK } from './block-clock.js';
import { test } from 'node:test';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { untilEverySeatHolds } from './lock-round-fixture.js';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { resultFinality, resultWindow } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { lockPort, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { b32, rand, RANDOMNESS, STAKE, WINDOW_MS, WINNER, GENESIS_HASH, wordsAt, playFor, warmPlay, contractFor, say, secretScalar, opts, wait, presentDay } from './window-fixture.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { encodeInputBatch, signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { init, step } from '../../nextblock/src/sim.js';
import { loaded, bedFrom } from './window-fixture.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { HOSTED } from './plugins/hosted.js';

const curve = { ...feldmanGroup, tweakPoint };
const END = WINNER.ticks;                      // 1320

async function signerNodes({ endIn = 9000, lagB = 0 } = {}) {
  // A CHAIN THAT BONDS THE ROUND'S TWO SIGNER NODES (RULED 2026-09-25), as lockRound in lock-round-fixture.js: both are
  // running daemons, so the claim key is their own live DKG; the round's beacon is that chain's, and the player seeds from it.
  const slot = bondedChainSlot(lockPort());
  const port = slot.port;
  // B'S FEDERATION VIEW, BLIND TO THE LOCKS NAMED IN `hiddenFromB` (kanban #2527): "B has not seen the stake" is the operator
  // side's fault only when B cannot verify the lock. Since #1598 (918e302c0) the entry relay hands an entry's locks on with the
  // entry, so a B merely not sent the lock by the client sees the stake about a second later - and this file's B-refuses
  // cases raced that relay (measured on de60f5b01: B refused the batch, then took the stake and refused the mark as
  // 'names inputs', or took the whole run). B now answers "no such contract" for a hidden lock, through every door - its
  // own and the relay's - until the test hands the lock (`lockOn(w.b)` unhides it).
  const hiddenFromB = new Set();
  const portB = new Proxy(port, { get(t, k, r) {
    if (k !== 'status') return Reflect.get(t, k, r);
    return async (o) => { const st = await t.status(o); return hiddenFromB.has(`${toHex(o.txid)}:${o.outIdx}`) ? { ...st, stored: null } : st; };
  } });
  const mk = (db, p = 0) => serve(db, { plugins: HOSTED, port: p, ...opts, stakeLocks: port, poolCurve: curve, finality: { everyMs: 100 }, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
  const dbA = openStore(':memory:');
  const dbB = openStore(':memory:');
  // `lagB`: B's chain view runs this many ms behind the clock - a node that has not got the latest blocks yet.
  const mkB = (db, p = 0) => serve(db, { plugins: HOSTED, port: p, ...opts, stakeLocks: portB, poolCurve: curve, finality: { everyMs: 100 }, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor,
    ...(lagB ? { windowChain: function lagging() { return CLOCK.viewAt(this.now() - lagB); } } : {}) });
  let a, b;
  const close = async () => { if (a) try { await a.close(); } catch { /* down */ } if (b) try { await b.close(); } catch { /* down */ } };
  // kanban #5132: close both seats if setup fails before returning w
  try {
    a = await mk(dbA);
    b = await mkB(dbB);
    const bPort = b.port;
    const wire = () => {
      for (const [d, o] of [[a, b], [b, a]]) {
        const there = [`http://127.0.0.1:${o.port}`];
        d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there;
      }
    };
    wire();
    const base = { ...contractFor([a.round.pubkey, b.round.pubkey], BigInt(WINDOW_MS), [a, b].map((d) => `http://127.0.0.1:${d.port}`)),
      custody: 'FEDERATION', federationId: TEST_FEDERATION_ID, startDeadlineTicks: undefined, protocolVersion: 39 };
    // `endIn`: THE ROUND IN THE PRESENT, its contract end this many ms from now (§13C's window opens at it).
    const drafted = endIn === null ? base : presentDay(base, testNow() + endIn);
    const c = { ...drafted, censusRoot: bondedChainFor(drafted.nodes, drafted, slot,
      { endpoints: [a, b].map((d) => `ws://127.0.0.1:${d.port}`), protocolVersions: [39], signers: [a.round.identity.secret, b.round.identity.secret] }).censusRoot };   // 2.0: signed bonds (#3897)
    const rid = roundId(c);
    const randomness = slot.randomnessFor({ contract: c }).hash;
    for (const d of [a, b]) {
      { const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) }); assert.equal(r.status, 201, await r.text()); }
      assumeAssigned(d.round, rid, c.nodes);
    }
    await untilEverySeatHolds([a, b], (d) => d.dkg.signerNodeFor(c.nodes), async () => { for (const d of [a, b]) await d.dkg.run(c.nodes); }, 'the round\'s claim key');
    return {
      get a() { return a; }, get b() { return b; }, c, rid, port, hiddenFromB, randomness, claimPk: a.dkg.signerNodeFor(c.nodes).pool.groupPublicKey,
      async downB() { await b.close(); },
      async upB() { b = await mkB(dbB, bPort); wire(); },
      close,
    };
  } catch (e) { await close(); throw e; }
}

/**
 * Joined at both signer nodes; the stake lock posted to the signer nodes named in `lockAt`
 * (a signer node not given it has not seen the stake, and refuses the entry's marks).
 * `messages`: the run - a first mark at 60, a mark at 1320. `alt`: another
 * first mark at 90 and a mark at 120 on it - the player's second chain.
 */
async function joinAndBuild(w, { lockAt = ['a', 'b'] } = {}) {
  // THE WINNER UNDER THIS ROUND'S OWN BEACON (window-fixture playFor): the recorded tape misses there.
  await warmPlay(WINNER, w.randomness);
  const play = playFor(WINNER, w.randomness);
  const session = ed25519.utils.randomSecretKey();
  const preimage = secretScalar();
  const e = rand(32);
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: WINNER.key,
    ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e), coefficients: [scalarFrom32(rand(32)) % FIELD], needed: 2, curve: feldmanGroup });
  const outpoint = { txid: rand(32), outIdx: 0n };
  // AND IT BRINGS ITS FEE LOCK (2026-09-21). `lock-fixture`'s federation is legal now - no base fee, as §22A
  // requires - so this round's gate mints fee locks, and pick (a)'s door refuses an entry that names none.
  // That is the production shape: a staked entry arrives with the 2% already locked to H(F).
  const feeSecret = rand(32);
  const feeOutpoint = { txid: rand(32), outIdx: 1n };
  const entry = {
    roundId: w.rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: sha256(preimage), stakeMsat: STAKE, feeMsat: entryFeeMsat(STAKE, 1000), donationMsat: 0n,
    joinTick: 0, worldSecret: play.worldSecret, vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0],
    feePreimage: feeSecret, stakeLockOutpoint: outpoint, feeLockOutpoint: feeOutpoint,
    claimKeyAttestationRef: b32(0x9a),
  };
  const eid = entryId(entry);
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk,
    refundPk: refundKeyOf(WINNER.key), expiration: w.port.height + 200 };
  await w.port.put(outpoint, fields);
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat,
    claimPk: w.claimPk, refundPk: refundKeyOf(WINNER.key), expiration: w.port.height + 200 };
  await w.port.put(feeOutpoint, feeFields);
  // A SIGNER NODE NOT IN `lockAt` CANNOT VERIFY THE LOCKS (kanban #2527): not even when the relay hands them on
  if (!lockAt.includes('b')) for (const o of [outpoint, feeOutpoint]) w.hiddenFromB.add(`${toHex(o.txid)}:${o.outIdx}`);
  const unhide = (d) => { if (d === w.b) for (const o of [outpoint, feeOutpoint]) w.hiddenFromB.delete(`${toHex(o.txid)}:${o.outIdx}`); };
  const lockOn = async (d) => assert.equal((await fetch(`http://127.0.0.1:${d.port}/lock?entry=${toHex(eid)}`,
    { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) })).status, 201);
  const feeOn = async (d) => assert.equal((await fetch(`http://127.0.0.1:${d.port}/fee-lock?entry=${toHex(eid)}`,
    { method: 'POST', body: JSON.stringify(lockFieldsToJson(feeFields)) })).status, 201);
  for (const [name, d] of [['a', w.a], ['b', w.b]]) {
    const base = `http://127.0.0.1:${d.port}`;
    { const r = await fetch(`${base}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); assert.equal(r.status, 201, await r.text()); }
    { const r = await fetch(`${base}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); assert.equal(r.status, 201, await r.text()); }
    if (lockAt.includes(name)) { await lockOn(d); await feeOn(d); }
  }
  const sign = (m) => joinSigned(encodeCheckpoint(m), ed25519.sign(checkpointId(m), session));
  const batchOf = (from, to, previousHash) => ({ roundId: w.rid, entryId: eid, previousHash, firstTick: from,
    ticks: Array.from({ length: to - from }, (_, t) => play.words(from + t)), liquidations: [], loads: bedFrom(from) });
  const markOf = (tick, h, input, previousHash) => ({ roundId: w.rid, entryId: eid, tick, stateHash: h,
    inputChainHash: batchId(input), previousHash, sessionPubkey: entry.sessionPubkey });
  const chain = (ticks) => {
    const st = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
    const out = [];
    let from = 0; let prevBatch = GENESIS_HASH; let prevMark = NO_PREVIOUS; let first = null;
    for (const to of ticks) {
      for (let t = from; t < to; t++) step(st, ...play.words(t));
      const b = batchOf(from, to, prevBatch);
      const m = markOf(to, Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))), b, prevMark);
      out.push(signedBatchOf(b, (id) => ed25519.sign(id, session)), sign(m));
      if (!first) first = checkpointId(m);
      from = to; prevBatch = batchId(b); prevMark = checkpointId(m);
    }
    return { messages: out, firstId: first };
  };
  const run = chain([60, END]);
  const alt = chain([90, 120]);
  // THE HONEST CLIENT'S TWO FIRST MARKS (client.js mark(): no receipt came back, so its head stayed NO_PREVIOUS): one input
  // chain 0..60..120, a first mark at 60 over the first batch and - its head still NO_PREVIOUS - a first mark at 120 over both
  const twoFirsts = (() => {
    const st = loaded(init(seedWordForEntry(entry, w.randomness || RANDOMNESS)));
    const out = []; const marks = [];
    let from = 0; let prevBatch = GENESIS_HASH;
    for (const to of [60, 120]) {
      for (let t = from; t < to; t++) step(st, ...play.words(t));
      const b = batchOf(from, to, prevBatch);
      const m = sign(markOf(to, Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))), b, NO_PREVIOUS));
      out.push(signedBatchOf(b, (id) => ed25519.sign(id, session)), m);
      marks.push(m);
      from = to; prevBatch = batchId(b);
    }
    return { messages: out, marks };
  })();
  // THE HANDED-OUT `lockOn` HANDS BOTH LOCKS. Every call site means "let this signer node see the stake", and
  // a stake is only seen when its stake lock AND its fee lock are in - so handing one alone left B with one
  // receipt where the test asks for two. The suite's own choreography is unchanged.
  return { twoFirsts, entry, eid, outpoint, feeOutpoint, messages: run.messages, firstId: run.firstId, alt: alt.messages, altFirstId: alt.firstId,
    lockOn: async (d) => { unhide(d); await lockOn(d); await feeOn(d); }, unhide };
}

async function at(d, w, run) {
  const rs = d.round.results(w.rid, run.eid).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body));
  const f = await fetch(`http://127.0.0.1:${d.port}/forfeit?round=${toHex(w.rid)}&entry=${toHex(run.eid)}`);
  const pub = await fetch(`http://127.0.0.1:${d.port}/results?round=${toHex(w.rid)}&entry=${toHex(run.eid)}`);
  const closing = ((await (await fetch(`http://127.0.0.1:${d.port}/closing?round=${toHex(w.rid)}`)).json())
    .find((s) => s.entry === toHex(run.eid))) || null;
  const nq = d.round.noQuorum(run.eid);
  return {
    receipts: Math.max(d.round.receiptCount(run.firstId), d.round.receiptCount(run.altFirstId)),
    results: [...new Set(rs.map((p) => `${p.outcome}/${p.score}`))],
    finality: resultFinality(d.round, w.rid, run.eid).state,
    noQuorum: nq ? nq.outcome : null, entryVoid: !!d.round.entryVoid(run.eid), refusedHere: !!d.round.refusedFirstMark(run.eid),
    closing: closing && { state: closing.state, attempts: closing.attempts, why: String(closing.lastWhy).slice(0, 60) },
    forfeit: { status: f.status, why: (await f.text()).slice(0, 60) },
    publicResults: { signed: Number(pub.headers.get('x-results')), noQuorum: pub.headers.get('x-no-quorum') },
    payoutTable: d.round.payout(w.rid) ? d.round.payout(w.rid).state : null,
  };
}
const until = async (fn, ms = 20000) => { for (let t = Date.now(); Date.now() - t < ms; await wait(200)) if (await fn()) return true; return false; };
const lockHeld = (w, run) => w.port.locks.has(`${toHex(run.outpoint.txid)}:${run.outpoint.outIdx}`);
const feeHeld = (w, run) => w.port.locks.has(`${toHex(run.feeOutpoint.txid)}:${run.feeOutpoint.outIdx}`);
const brief = (x) => ({ results: x.results, finality: x.finality, noQuorum: x.noQuorum, entryVoid: x.entryVoid, closing: x.closing && x.closing.state,
  forfeit: x.forfeit.status, publicResults: x.publicResults, payoutTable: x.payoutTable });
const VOIDED = { results: [], finality: 'VOID', noQuorum: 'VOID', entryVoid: false, closing: 'VOID', forfeit: 409,
  publicResults: { signed: 0, noQuorum: 'VOID' }, payoutTable: null };

import { msForTicks } from '../../arena-protocol/src/tick.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';

/** THE MALICIOUS SEAT: seat `b` as its peers reach it, except GET /equivocation, answered with `pair` (two signed marks). */
async function lyingFront(b, pair) {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    if (pair && req.method === 'GET' && req.url.startsWith('/equivocation')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(Buffer.from(pair));
    }
    try {
      const r = await fetch(`http://127.0.0.1:${b.port}${req.url}`, { method: req.method,
        headers: { 'content-type': req.headers['content-type'] || 'application/octet-stream' },
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : Buffer.concat(chunks) });
      const out = Buffer.from(await r.arrayBuffer());
      const headers = {};
      r.headers.forEach((v, k) => { if (!['content-length', 'transfer-encoding', 'connection'].includes(k)) headers[k] = v; });
      res.writeHead(r.status, headers); res.end(out);
    } catch (e) { res.writeHead(502); res.end(String(e.message)); }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections?.(); }) };
}

async function lateStakeRound(lie) {
  const w = await signerNodes({ endIn: 200000 });
  let front = null;
  try {
    const run = await joinAndBuild(w, { lockAt: [] });
    const deadlineMs = Number(w.c.startTimeMs) + Number(msForTicks(startDeadlineOf(w.c)).ms);
    skipTo(deadlineMs + 2000);
    // THE STAKE IS SEEN HELD ONLY NOW, after the entry's start deadline on the round clock - the federation was slow, not the player
    await run.lockOn(w.a); await run.lockOn(w.b);
    const said = { a: [], b: [] };
    for (const m of run.twoFirsts.messages) for (const [k, d] of [['a', w.a], ['b', w.b]]) {
      const x = await say(d.port, m);
      said[k].push(typeof x === 'string' ? x.slice(0, 90) : `binary ${x.length}`);
    }
    // THE MALICIOUS SEAT IS B AS SEAT A REACHES IT: it answers /equivocation with the player's two refused first marks
    const [m60, m120] = run.twoFirsts.marks;
    const pair = new Uint8Array(m60.length + m120.length); pair.set(m60, 0); pair.set(m120, m60.length);
    front = await lyingFront(w.b, lie ? pair : null);
    w.a.verifier.peers = [front.url];
    await Promise.all([say(w.a.port, `close ${toHex(w.rid)}`), say(w.b.port, `close ${toHex(w.rid)}`)]);
    await wait(1500);
    skipTo(Number(roundEndMs(w.c)) + 605000 + 100);                        // past the result window (WINDOW-10-SPEC)
    await until(() => w.a.round.noQuorum(run.eid) || ['FINAL', 'FORFEIT', 'VOID'].includes(resultFinality(w.a.round, w.rid, run.eid).state), 30000);
    await wait(300);
    const after = await at(w.a, w, run);
    const facts = { said, entryVoid: { a: !!w.a.round.entryVoid(run.eid), b: !!w.b.round.entryVoid(run.eid) },
      receipts: run.twoFirsts.marks.map((m) => w.a.round.receiptCount(checkpointId(decodeCheckpointOf(m)))),
      whyA: (w.a.round.noQuorum(run.eid) || {}).why || null, a: brief(after) };
    console.log(`  FACTS (q90-1, ${lie ? 'lying' : 'honest'} peer):`, JSON.stringify(facts));
    return facts;
  } finally { if (front) await front.close(); await w.close(); }
}
import { decodeCheckpoint } from '../../arena-protocol/src/checkpoint.js';
const decodeCheckpointOf = (m) => decodeCheckpoint(m.subarray(0, m.length - 64));

test('q90-seat-play-1 control: a late-seen stake makes the entry ENTRY_VOID, both first marks are refused everywhere, and the honest seat ends it VOID', async () => {
  const f = await lateStakeRound(false);
  for (const k of ['a', 'b']) for (const x of f.said[k].filter((_, i) => i % 2 === 1)) assert.match(x, /ENTRY_VOID|not receipted|refus|error/i, `${k} receipted a first mark`);
  assert.equal(f.a.noQuorum, 'VOID', 'with every seat honest the late-stake entry is VOID');
});

test('q90-seat-play-1: one seat\'s /equivocation pair of two never-carried first marks turns the late-stake VOID into FORFEIT at an honest seat', async () => {
  const f = await lateStakeRound(true);
  assert.deepEqual(f.receipts, [0, 0], 'neither first mark was ever receipted');
  assert.notEqual(f.a.noQuorum, 'FORFEIT', `one peer's pair of two refused, never-carried first marks forfeited an honest player's stake: ${f.whyA}`);
  assert.equal(f.a.noQuorum, 'VOID', 'the late-stake entry is VOID, as with every seat honest');
});
