// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// ONE FREE ROUND AT WHOLE SEATS, ONE PLAYER WHO SENDS WHAT THE TEST SAYS: closed at its end, then read past final_after and past the re-run window (kanban #7199).
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';

import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { resultFinality } from '../src/finality.js';
import { assumeAssigned } from './assignment.js';
import { rand, WINDOW_MS, WINNER, GENESIS_HASH, contractFor, bedFrom, loaded, playFor, say, opts, wait, RANDOMNESS } from './window-fixture.js';
import { testNow, skipTo, decidesFromMs } from './test-clock.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { ENTRY_PROOF_HEADER, entryProofDigest } from '../../arena-protocol/src/entry-proof.js';
import { encodeInputBatch, batchId, joinSignedBatch } from '../../arena-protocol/src/batch.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { HOSTED } from './plugins/hosted.js';
import { lockPort } from './lock-fixture.js';
import { lockRound, lockAndPlay, nameAddress, standing, proposerOf } from './lock-round-fixture.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { LOSER } from './window-fixture.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const loadedOnce = (s) => ({ s, load() { loaded(s); } });
/** `n` ticks a player really drove, and the bed he drove them with. */
export const drivenTicks = (n) => ({ ticks: Array.from({ length: n }, (_, t) => playFor(WINNER, RANDOMNESS).words(t)), loads: bedFrom(0) });
export const idleTicks = (n) => ({ ticks: Array.from({ length: n }, () => [0, 0, 0, 0, 0]) });
/** One line of what came of it, for the log. */
export const factsOf = (r) => JSON.stringify({ sent: r.answers, results: r.results.map((x) => x.join()).join(' '), posted: r.posted.join(), closing: r.closing, why: r.why,
  later: r.later.map((l) => `${l.name}: ${[...new Set(l.states)].join('+')}`), lastWhy: r.later.at(-1).why.slice(0, 90) });

/**
 * `sends`: what the player sends, in order: { batch: { ticks, loads } }, { mark: { tick, over } } (`over` a hash; the head of the batches sent without it),
 * or { bytes }. `prepare(seats)`: before anything is sent. `serves`: one serve() a seat. `waitPosted`: the clock moves past the posting deadline only once every seat holds the threshold's postings.
 */
export async function runWalkAway({ sends = [], version = 42, serves = [serve, serve], waitPosted = true, prepare = null }) {
  const mk = (serve) => serve(openStore(':memory:'), { plugins: HOSTED, port: 0, ...opts, finality: { everyMs: 100 } });
  const seats = [];
  try {
    for (const s of serves) seats.push(await mk(s));
    const [a] = seats;
    if (prepare) prepare(seats);
    for (const d of seats) { const there = seats.filter((o) => o !== d).map((o) => `http://127.0.0.1:${o.port}`); d.verifier.peers = there; d.stakeSecrets.peers = there; d.dkg.peers = there; }
    const base = contractFor(seats.map((d) => d.round.pubkey), BigInt(WINDOW_MS), seats.map((d) => `http://127.0.0.1:${d.port}`));
    const start = BigInt(testNow() + 4000);
    const c = { ...base, stakeMsat: 0n, federationId: new Uint8Array(32), protocolVersion: version,
      startTimeMs: start, entryCloseMs: start - 200n, committeeTimeMs: start - 60000n };
    const rid = roundId(c);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
      assert.equal(r.status, 201, `round: ${r.status === 201 ? '' : await r.text()}`);
      assumeAssigned(d.round, rid, c.nodes);
    }
    const session = ed25519.utils.randomSecretKey();
    const entry = { roundId: rid, playerPubkey: WINNER.key, sessionPubkey: ed25519.getPublicKey(session),
      stakeCommitment: rand(32), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0, worldSecret: WINNER.worldSecret,
      vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    for (const d of seats) {
      const r = await fetch(`http://127.0.0.1:${d.port}/entry`, { method: 'POST', body: encodeEntryContract(entry),
        headers: { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) } });
      assert.equal(r.status, 201, `entry: ${r.status === 201 ? '' : await r.text()}`);
    }
    while (testNow() < Number(start) + 100) await wait(50);
    const answers = [];
    const st = loadedOnce(init(seedWordForEntry(entry, RANDOMNESS)));
    let head = GENESIS_HASH, next = 0, previousHash = NO_PREVIOUS;
    for (const s of sends) {
      let bytes = s.bytes;
      if (s.batch) {
        const ticks = s.batch.ticks || [], loads = s.batch.loads || [];
        const b = { roundId: rid, entryId: eid, previousHash: head, firstTick: next, ticks, liquidations: [], loads };
        if (loads.length) st.load();
        for (const w of ticks) step(st.s, ...w);
        next += ticks.length; head = batchId(b);
        bytes = joinSignedBatch(encodeInputBatch(b), ed25519.sign(head, session));
      } else if (s.mark) {
        if (s.mark.tick) skipTo(Math.max(testNow(), Number(start) + s.mark.tick * 50 + 500));
        const m = { roundId: rid, entryId: eid, tick: s.mark.tick || 0, stateHash: Uint8Array.from(Buffer.from(stateHash(st.s), 'hex')),
          inputChainHash: s.mark.over || head, previousHash, sessionPubkey: entry.sessionPubkey };
        previousHash = checkpointId(m);
        bytes = joinSigned(encodeCheckpoint(m), ed25519.sign(previousHash, session));
      }
      const got = [];
      for (const d of seats) { const r = await say(d.port, bytes); got.push(typeof r === 'string' ? r.slice(0, 90) : `receipt of ${r.length} bytes`); }
      answers.push([...new Set(got)].join(' | '));
      if (s.mark) await wait(300);
    }
    skipTo(Number(roundEndMs(c)) + 1000);
    for (const d of seats) assert.equal(await say(d.port, `close ${toHex(rid)}`), 'closed');
    const results = (d) => [...new Set(d.round.results(rid, eid).map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome}/${p.score}`; }))];
    for (let t = Date.now(); Date.now() - t < 8000 && !seats.every((d) => results(d).length); await wait(100));
    const s = (await (await fetch(`http://127.0.0.1:${a.port}/closing?round=${toHex(rid)}`)).json()).find((x) => x.entry === toHex(eid)) || {};
    // A SEAT POSTS THE TRANSCRIPT IN THE SECONDS AFTER IT SIGNED, and from protocol 22 a posting counts to the window's open + 120 s: the clock is
    // not moved past that before the postings are there, or the jump itself makes the entry VOID
    const needed = receiptsNeeded(seats.length);
    const posted = () => seats.map((d) => d.round.postings(rid, eid).length);
    if (waitPosted && results(a).length) for (let t = Date.now(); Date.now() - t < 8000 && posted().some((n) => n < needed); await wait(50));
    const out = { version, answers, posted: posted(), needed, results: seats.map(results), closing: s.state, why: String(s.lastWhy || '').slice(0, 90), later: [] };
    const finalAfter = await decidesFromMs(c);
    for (const [name, at] of [['final_after', finalAfter + 1000], ['re-run window over', finalAfter + 602000], ['a day later', finalAfter + 86400000]]) {
      skipTo(at); await wait(2500);
      const f = resultFinality(a.round, rid, eid);
      out.later.push({ name, state: f.state, states: seats.map((d) => resultFinality(d.round, rid, eid).state), holdsRound: !!f.holdsRound, noQuorum: !!f.noQuorum, results: results(a), why: String(f.why || '').slice(0, 200) });
      if (out.later.at(-1).states.every((x) => x === 'FINAL')) break;   // FINAL is for good
    }
    return out;
  } finally { for (const d of seats) { try { await d.close(); } catch { /* the run's error is the one to report */ } } }
}

const OTHER_ADDRESS = 'other@pay.example';
const keyOf = (o) => `${toHex(o.txid)}:${o.outIdx}`;
/**
 * A PAID POT, TO THE END OF ITS MONEY: one plays and wins, the other sends what `sends` says - as runWalkAway's, each with `to`, the numbers of the seats it
 * reaches (all of them without it), and { batch: { played: n } } for n ticks of his own run. Both name an address. `serves`: one serve() a seat.
 * The fixture's client makes the stock lock only: from protocol 40 a test sets ARENA_TEST_NAMED_CLAIM_HEIGHT above the census height, so the round locks to it.
 * Answers what each seat signed and holds of either, every transaction the federation took, and whose locks are left in it.
 */
export async function runPaidPot({ sends = [], version = 42, serves = [serve, serve] }) {
  const port = lockPort(), taken = new Map(), settle = port.settle;
  port.moduleVersion = async () => ({ major: 1, minor: 100 });
  port.settle = async (x) => { const r = await settle(x); if (r.accepted && !taken.has(r.txid)) taken.set(r.txid, { claims: x.claims, refunds: x.refunds || [], payouts: x.payouts }); return r; };
  const w = await lockRound({ port, n: serves.length, serves, round: { protocolVersion: version, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients) },
    endMs: testNow() + 1800000, serveOpts: { winningsEveryMs: 500, donationSets: [TEST_DONATION_SET_KEYS_REGTEST] } });   // both sets pay keys, or no fee lock is claimed (protocol22-fixture.js)
  try {
    const { nodes, c, rid } = w, everyone = nodes.map((_, i) => i);
    skipTo(Math.max(testNow(), Number(c.committeeTimeMs) + 100));   // the committee is formed: entry is open
    const won = await lockAndPlay(w, WINNER, { address: true });
    const session = ed25519.utils.randomSecretKey();
    const other = await lockAndPlay(w, LOSER, { noMarks: true, session });
    await nameAddress(nodes, other, OTHER_ADDRESS);
    skipTo(Math.max(testNow(), Number(c.startTimeMs) + 500));
    const st = loadedOnce(init(seedWordForEntry(other.entry, w.randomness))), tape = playFor(LOSER, w.randomness);
    let head = GENESIS_HASH, next = 0, previousHash = NO_PREVIOUS;
    const answers = [];
    for (const s of sends) {
      let bytes;
      if (s.batch) {
        const ticks = s.batch.played ? Array.from({ length: s.batch.played }, (_, t) => tape.words(next + t)) : [], loads = ticks.length ? bedFrom(next) : [];
        const b = { roundId: rid, entryId: other.eid, previousHash: head, firstTick: next, ticks, liquidations: [], loads };
        if (loads.length) st.load();
        for (const t of ticks) step(st.s, ...t);
        next += ticks.length; head = batchId(b);
        bytes = joinSignedBatch(encodeInputBatch(b), ed25519.sign(head, session));
      } else {
        const tick = s.mark.tick || 0;
        if (tick) skipTo(Math.max(testNow(), Math.min(Number(c.startTimeMs) + Math.ceil(tick * 1000 / 60) + 500, Number(roundEndMs(c)) - 1000)));
        const m = { roundId: rid, entryId: other.eid, tick, stateHash: Uint8Array.from(Buffer.from(stateHash(st.s), 'hex')),
          inputChainHash: s.mark.over || head, previousHash, sessionPubkey: other.entry.sessionPubkey };
        previousHash = checkpointId(m);
        bytes = joinSigned(encodeCheckpoint(m), ed25519.sign(previousHash, session));
      }
      const got = [];
      for (const i of s.to || everyone) { const r = await say(nodes[i].port, bytes); got.push(typeof r === 'string' ? r.slice(0, 90) : `receipt of ${r.length} bytes`); }
      answers.push([...new Set(got)].join(' | '));
      if (s.mark) await wait(300);
    }
    skipTo(Math.max(testNow(), Number(roundEndMs(c)) + 1000));
    await Promise.all(nodes.map((d) => say(d.port, `close ${toHex(rid)}`)));
    const win = windowsOf(c);
    const signed = (d, p) => [...new Set(d.round.results(rid, p.eid).map((r) => { const x = decodePlayerResult(splitSignedResult(r.bytes).body); return `${x.outcome}/${x.score}`; }))].join() || '-';
    const finality = (d, p) => resultFinality(d.round, rid, p.eid);
    const until = async (ok, ms) => { for (const t = Date.now(); Date.now() - t < ms && !(await ok()); await wait(200)); };
    // the postings count only from inside the window: they are waited for before the clock moves on; the other's may never come
    const posted = (p) => nodes.every((d) => finality(d, p).published === true);
    skipTo(Math.max(testNow(), Number(win.openMs) + 1000));
    await until(() => posted(won), 25000);
    await until(() => posted(other), 8000);
    const states = async () => Promise.all(nodes.map((d) => standing(d, w)));
    const out = { answers, proposer: nodes.indexOf(proposerOf(w)), won: null, other: null, final: [] };
    const settled = async () => (await states()).every((x) => x.state === 'ACCEPTED');
    for (const [name, at, ms] of [['final_after', Number(win.finalAfterMs) + 1000, 12000], ['re-run window over', Number(win.finalAfterMs) + 602000, 15000], ['a day later', Number(win.finalAfterMs) + 86400000, 8000]]) {
      skipTo(at);
      await until(settled, ms);
      out.final.push({ name, won: nodes.map((d) => finality(d, won).state).join(), other: nodes.map((d) => finality(d, other).state).join(), settlement: (await states()).map((x) => x.state).join(), taken: taken.size });
    }
    out.won = nodes.map((d) => signed(d, won)); out.other = nodes.map((d) => signed(d, other));
    out.void = nodes.map((d) => (d.round.entryVoid(other.eid) ? 1 : 0)).join('');
    out.why = [...new Set((await states()).map((x) => String(x.why || '').slice(0, 160)))];
    const whose = new Map([[keyOf(won.outpoint), 'winner stake'], [keyOf(other.outpoint), 'other stake'], [keyOf(won.feeOutpoint), 'winner fee'], [keyOf(other.feeOutpoint), 'other fee']]);
    const keys = new Map([[toHex(refundKeyOf(WINNER.key)), 'winner'], [toHex(refundKeyOf(LOSER.key)), 'other']]);
    out.taken = [...taken.values()].map((t) => ({ claims: t.claims.map((x) => whose.get(keyOf(x.outpoint)) || 'a lock of the seats'), refunds: t.refunds.map((x) => whose.get(keyOf(x.outpoint)) || 'a lock of the seats'),
      payouts: t.payouts.map((p) => `${p.sent ? 'sent ' : ''}${keys.get(toHex(p.payoutPk)) || 'elsewhere'} ${p.msat}`) }));
    out.left = [...whose].filter(([k]) => port.locks.has(k)).map(([, v]) => v);   // not claimed: goes back to its own player when it expires
    const paidTo = (host) => w.lnurl.issued.filter((i) => i.host === host && port.gatewayPayments.some((g) => g.paymentHash === i.paymentHash)).map((i) => i.amountMsat);
    out.asked = w.lnurl.issued.map((i) => `${i.host} ${i.amountMsat}`);
    out.gateway = port.gatewayPayments.map((g) => String(g.amountMsat));
    out.paidTo = paidTo('pay.example').map(String);
    out.stakeMsat = String(won.fields.amountMsat);
    return out;
  } finally { await w.close(); }
}
export const potFacts = (r) => JSON.stringify(r);
