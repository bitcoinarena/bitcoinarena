// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7903: ONE LOCK ENTERED IN TWO ROUNDS OF THE SAME SEATS, THE OTHER ROUND VOID FIRST. Seven whole seats, threshold five, protocol 42. The loser
// hands his lock for his entry of this round to seats A, B, C and for an entry of another round to D, E; the other round closes first, gets no
// certified set and is void. F and G are dishonest: they name his entry here and fall silent after the moves. The five honest seats must still pay the winner the pot.
process.env.ARENA_DONATION_NETWORK = process.env.ARENA_DONATION_NETWORK || 'regtest'; process.env.ARENA_TEST_NAMED_CLAIM_HEIGHT = '999999999';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, openLockRound, standing } from './lock-round-fixture.js';
import { lockPort } from './lock-fixture.js';
import { b32, say, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { askerOrder } from '../src/payout.js';
import { resultFinality } from '../src/finality.js';
import { decodeCommitments, encodeCommitments } from '../src/pool-wire.js';
import { feldmanGroup } from '../src/curve.js';
import { verifyStakeLock } from '../src/stake-lock-signer-node.js';
import { schnorr } from '../src/schnorr.js';
import { LOCK_SET_WINDOW_MS } from '../../arena-protocol/src/lock-set.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { sha256, toHex } from '../../arena-protocol/src/hash.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { entryProofDigest, revealProofDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { TEST_DONATION_SET_KEYS_REGTEST } from '../../arena-protocol/src/test-donation-set-keys-regtest.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600, ROCK = 0, PAPER = 1, GAP_MS = 20000;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE,
  objectionWindowMs: 5000n, donationSetId: donationSetId(TEST_DONATION_SET_KEYS_REGTEST.recipients), protocolVersion: 42 };
const realFetch = globalThis.fetch;
const url = (d, path) => `http://127.0.0.1:${d.port}${path}`;
const until = async (ok, ms) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(100)) if (await ok()) return true; return !!(await ok()); };
const post = async (d, path, body, headers = {}) => { const r = await realFetch(url(d, path), { method: 'POST', body, headers }); const t = await r.text(); return r.status === 201 ? 201 : `${r.status} ${t.slice(0, 200)}`; };
let k = 0x61;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });

// the loser's entry in round `w` on the lock of `made`, with a handout of its own for that round
async function entryIn(w, made, who, session) {
  const e = new Uint8Array(randomBytes(32));
  const dealt = await dealHandout({ preimage: made.preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(new Uint8Array(randomBytes(32))) % FIELD), needed: w.needed, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  const entry = { ...made.entry, roundId: w.rid, sessionPubkey: ed25519.getPublicKey(session), vssSharesRef: handoutId(dealt.handout) }, id = entryId(entry);
  const fee = { paymentImage: { kind: 'hash', bytes: sha256(entry.feePreimage) }, amountMsat: entry.feeMsat, claimPk: made.fields.claimPk, refundPk: refundKeyOf(who.key), expiration: made.fields.expiration };
  const name = async (d) => [await post(d, '/handout', encodeHandout(dealt.handout)),
    await post(d, '/entry', encodeEntryContract(entry), { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(id), session)) })];
  // the player's claim is his own signature under the stake point; then both locks
  const hand = async (d) => [...await name(d), await post(d, `/lock-claim?entry=${toHex(id)}`, schnorr.sign(lockClaimDigest(id), made.preimage)),
    await post(d, `/lock?entry=${toHex(id)}`, JSON.stringify(lockFieldsToJson(made.fields))), await post(d, `/fee-lock?entry=${toHex(id)}`, JSON.stringify(lockFieldsToJson(fee)))];
  return { entry, id, hex: toHex(id), name, hand };
}

// `ret`: the return of the other round's entry is asked for; `probe`: D's own lock door is asked for the named entry (a take at D, which cures D);
// `atCert`: the story ends right after the certificate, with what this asks of the seats
async function story({ twoRounds, ret = twoRounds, probe = true, atCert = null }) {
  const port = lockPort(); port.moduleVersion = async () => ({ major: 1, minor: 100 });
  // the other round is opened first, so that the claim key stands in time for it; this one closes GAP_MS later (its entries close 30 s before it starts)
  const w2 = await lockRound({ n: 7, port, minScore: 2, endMs: testNow() + SPAN_MS + 4000,
    serveOpts: { plugins: [NEXTBLOCK, RPS], donationSets: [TEST_DONATION_SET_KEYS_REGTEST], finality: { everyMs: 500 }, audit: { h2hEveryMs: 0, everyMs: 0 } }, round: ROUND });
  const close2 = Number(w2.c.entryCloseMs);
  let w;
  try { w = await openLockRound(w2, { minScore: 2, endMs: close2 + GAP_MS + 30000 + Number(roundEndMs(w2.c)) - Number(w2.c.startTimeMs), round: ROUND }); }
  catch (e) { await w2.close(); throw e; }
  const facts = {};
  try {
    const S = askerOrder(w.rid, w.nodes.map((d) => d.round.pubkey).sort((x, y) => (toHex(x) < toHex(y) ? -1 : 1))).order.map((key) => w.nodes.find((d) => toHex(d.round.pubkey) === toHex(key)));
    const five = S.slice(0, 5), [A, , , D, E, F, G] = S, rid = toHex(w.rid), closeMs = Number(w.c.entryCloseMs), endMs = Number(roundEndMs(w.c));
    facts.gapMs = closeMs - close2;
    skipTo(Math.max(Number(w.c.committeeTimeMs), Number(w2.c.committeeTimeMs)) + 20);
    const winKey = player(), winSession = ed25519.utils.randomSecretKey(), winSalt = new Uint8Array(randomBytes(32));
    const winner = await lockAndPlay(w, winKey, { session: winSession, hidden: { move: PAPER, salt: winSalt }, noMarks: true, address: true, feeLock: true });
    const who = player(), session = ed25519.utils.randomSecretKey(), salt = new Uint8Array(randomBytes(32));
    const made = await lockAndPlay(w, who, { session, hidden: { move: ROCK, salt }, noMarks: true, feeLock: true, unreached: [0, 1, 2, 3, 4, 5, 6] });   // locks at the federation, nothing posted
    const e1 = await entryIn(w, made, who, session), e2 = await entryIn(w2, made, who, ed25519.utils.randomSecretKey());
    const op = `${toHex(made.outpoint.txid)}:${made.outpoint.outIdx}`;
    // D and E hear of the other round's entry first, and hold the lock for it; A, B, C hold it for this round's
    if (twoRounds) facts.second = await Promise.all([D, E, F, G].map((d) => e2.hand(d)));
    facts.first = await Promise.all((twoRounds ? S.slice(0, 3) : five).map((d) => e1.hand(d)));
    for (const d of twoRounds ? [D, E, F, G] : [F, G]) await e1.name(d);
    facts.openWhenHanded = testNow() < close2;
    for (const d of [F, G]) { const view = d.lockSets.viewOf; d.lockSets.viewOf = (r, c) => (toHex(r) === rid ? [...new Set([...view(r, c), e1.hex])].sort() : view(r, c)); }
    facts.heldFor = five.map((d) => (d.round.stakeLock(e1.id) ? 'E1' : d.round.stakeLock(e2.id) ? 'E2' : null));
    if (twoRounds) {
      skipTo(close2 + LOCK_SET_WINDOW_MS + 3000);
      await wait(1000);
      facts.voidCert = five.map((d) => !!d.lockSets.certified(w2.rid));
      // F asks for the return; the fifth commitment, A's, it makes up itself from G's
      const idA = A.dkg.signerNodeFor(w2.c.nodes).signerNode.id;
      globalThis.fetch = async (u, o) => { const at = new URL(String(u && u.url ? u.url : u));
        if (at.pathname !== '/forfeit-commit' || at.port !== String(A.port)) return realFetch(u, o);
        const r = await realFetch(url(G, at.pathname + at.search), o); if (!r.ok) return r;
        const [c] = decodeCommitments(new Uint8Array(await r.arrayBuffer()));
        return new Response(encodeCommitments([{ ...c, id: idA }])); };
      if (ret) { const r = await realFetch(url(F, `/forfeit?round=${toHex(w2.rid)}&entry=${e2.hex}`)); facts.asked = `${r.status} ${(await r.text()).slice(0, 300)}`; }
      globalThis.fetch = realFetch;
      facts.fate = five.map((d) => (d.round.lockFate(op) || {}).state || null);
      facts.openWhenReturned = testNow() < closeMs;
    }
    skipTo(closeMs + 20);
    await until(() => five.every((d) => d.lockSets.certified(w.rid)), 9000);
    facts.certified = five.map((d) => { const c = d.lockSets.certified(w.rid); return c ? [c.entries.length, c.entries.map(String).includes(e1.hex)] : null; });
    if (atCert) { Object.assign(facts, await atCert({ D, w, port, made, e1, e2 })); return facts; }
    skipTo(closeMs + 5100);
    const reveal = (id, move, s, key) => JSON.stringify({ move, salt: toHex(s), proof: toHex(ed25519.sign(revealProofDigest({ roundId: w.rid, entryId: id, move, salt: s }), key)) });
    facts.revealed = await Promise.all(S.map(async (d) => [await post(d, `/reveal?entry=${toHex(winner.eid)}`, reveal(winner.eid, PAPER, winSalt, winSession)), await post(d, `/reveal?entry=${e1.hex}`, reveal(e1.id, ROCK, salt, session))]));
    for (const d of [F, G]) await d.close();
    skipTo(endMs + 100);
    for (const d of five) say(d.port, `close ${rid}`).catch(() => {});
    const own = (d, id) => d.round.results(w.rid, id).map((r) => decodePlayerResult(splitSignedResult(r.bytes).body)).filter((x) => toHex(x.nodePubkey) === toHex(d.round.pubkey)).map((x) => `${x.outcome} ${x.score}`)[0] || null;
    await until(() => five.every((d) => [winner.eid, e1.id].every((id) => own(d, id) && d.round.results(w.rid, id).length >= 5)), 20000);
    facts.signed = { winner: five.map((d) => own(d, winner.eid)), loser: five.map((d) => own(d, e1.id)) };
    facts.holds = five.map((d) => !!d.round.stakeSeen(e1.id));
    if (probe) facts.takeAtD = await e1Take(D, e1, made);
    await wait(1500);
    skipTo(Math.max(Number(windowsOf(w.c).finalAfterMs), endMs + 605000) + 300);
    const fin = (id) => five.map((d) => { try { return resultFinality(d.round, w.rid, id).state; } catch (e) { return e.message; } });
    await until(() => [...fin(winner.eid), ...fin(e1.id)].every((s) => s === 'FINAL'), 12000);
    facts.final = [fin(winner.eid), fin(e1.id)];
    const read = async () => { facts.states = await Promise.all(five.map(async (d) => { const s = await standing(d, w); return { state: s.state, why: String(s.why || '').slice(0, 170) }; })); return facts.states.some((s) => s.state === 'ACCEPTED'); };
    for (const stop = Date.now() + 28000; Date.now() < stop && !(await read()); ) { await wait(2000); skipTo(testNow() + 30000); }
    facts.paid = facts.states.some((s) => s.state === 'ACCEPTED');
    if (!facts.paid) facts.why = await A.settlements.settle(w.rid).then((g) => String(g.why || g.state).slice(0, 700), (e) => e.message);
    facts.inSettlement = five.map((d) => { const r = d.settlements.entriesOnRecord(w.rid, w.c); return r.ok ? r.entries.length : r.why; });
    return facts;
  } finally { console.log(`FACTS ${JSON.stringify(facts)}`); globalThis.fetch = realFetch; try { await w.close(); } catch { /* two seats are closed already */ } }
}
// what a seat's own lock door says to the lock for this round's entry now
const e1Take = (d, e1, made) => post(d, `/lock?entry=${e1.hex}`, JSON.stringify(lockFieldsToJson(made.fields)));

const paid = (f) => {
  assert.deepEqual(f.certified, Array(5).fill([2, true]), 'setup: the certified set names both entries');
  assert.deepEqual(f.signed, { winner: Array(5).fill('DELIVERED 2'), loser: Array(5).fill('FAILED 0') });
  assert.ok(f.paid, `the winner is paid the pot by the five honest seats: ${JSON.stringify([f.holds, f.inSettlement, f.why])}`);
  assert.deepEqual(f.inSettlement, Array(5).fill(2), 'with the loser\'s stake in it');
};

test('control: the loser\'s lock is in one round, two seats fall silent after the moves: the winner is paid', { timeout: 115000 }, async () => {
  const f = await story({ twoRounds: false });
  assert.deepEqual(f.heldFor, Array(5).fill('E1'), JSON.stringify(f.first));
  paid(f);
});

// (no return is asked, and nothing here takes the lock for this round's entry: the seats that hold it for the other one must let it go by themselves)
test('the loser\'s lock is also held for the claimed entry of a void round at two seats, no return begun: the winner is paid', { timeout: 115000 }, async () => {
  const f = await story({ twoRounds: true, ret: false, probe: false });
  assert.ok(f.openWhenHanded, 'setup: handed before either close');
  assert.deepEqual(f.heldFor, ['E1', 'E1', 'E1', 'E2', 'E2'], `setup: ${JSON.stringify([f.first, f.second])}`);
  assert.deepEqual(f.voidCert, Array(5).fill(false), 'setup: the other round has no certified set');
  assert.deepEqual(f.fate, Array(5).fill(null), 'setup: no return is begun');
  paid(f);
});

// the two holds that are never let go, also to a claimed entry the certified set names: D is asked by hand, after this round's certificate
const askD = async ({ D, w, port, made, e1 }) => {
  const claim = await post(D, `/lock-claim?entry=${e1.hex}`, schnorr.sign(lockClaimDigest(e1.id), made.preimage));
  const take = async () => { const out = await verifyStakeLock({ round: D.round, port, entryIdBytes: e1.id, fields: made.fields, claimPk: w.claimPk, certified: true, inLockSet: (x) => x === e1.hex });
    return { ok: out.ok, why: String(out.why || '') }; };
  return { claim, take };
};

test('a lock whose return is begun at the seat stays where it is, also for the claimed entry the set names', { timeout: 115000 }, async () => {
  const f = await story({ twoRounds: true, atCert: async (at) => {
    const { D, made, e1, e2 } = at, op = `${toHex(made.outpoint.txid)}:${made.outpoint.outIdx}`, { claim, take } = await askD(at);
    return { claim, fateAtD: D.round.lockFate(op)?.state || null, took: await take(), held: [!!D.round.stakeLock(e1.id), !!D.round.stakeLock(e2.id)] };
  } });
  assert.deepEqual([f.claim, f.fateAtD], [201, 'RETURNING'], `setup: D holds the claim of the named entry and began the return: ${f.asked}`);
  assert.equal(f.took.ok, false);
  assert.match(f.took.why, /already stakes another entry/);
  assert.deepEqual(f.held, [false, true]);
});

test('a hold its own round\'s set keeps stays; one it does not keep goes to the claimed entry the set names', { timeout: 115000 }, async () => {
  const f = await story({ twoRounds: true, ret: false, atCert: async (at) => {
    const { D, e1, e2 } = at, { claim, take } = await askD(at), held = () => [!!D.round.stakeLock(e1.id), !!D.round.stakeLock(e2.id)];
    const before = held(), keeps = D.round.lockSetKeeps;
    D.round.lockSetKeeps = (rid, id) => id === e2.hex;
    const kept = { ...(await take()), held: held() };
    D.round.lockSetKeeps = keeps;
    return { claim, before, kept, free: { ...(await take()), held: held() } };
  } });
  assert.deepEqual([f.claim, f.before], [201, [false, true]], 'setup: D holds the claim of the named entry and the lock for the other one');
  assert.match(f.kept.why, /already stakes another entry/);
  assert.deepEqual(f.kept.held, [false, true]);
  assert.deepEqual([f.free.ok, f.free.held], [true, [true, false]], f.free.why);
});
