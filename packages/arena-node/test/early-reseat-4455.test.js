// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN EARLY RESEAT OF A TABLE WHOSE CLAIM KEY CANNOT FORM (kanban #4455, spec ruling #4455 comment 13599; #4449 / #4450 rule 5).
//
// The live case (2026-12-05): the paid RPS table's seating of seven - four members on the new code (b3, b6, b7, m7), two outside members on
// 2026.1.9.31 without key epochs, one outside member answering 500 - could not form key epoch 1, and ruling #4450 (5) left the table VOID
// with nothing to change its seating. Here, fourteen seats in one process (the #4056 harness): the four members' epoch 1 FAILS after 30
// minutes (no further attempt), each signs STALLED naming the three that never took part, the words travel by GET /claim-key-stalled, three
// of them (f+1 of 7) trigger at every seat alike - H from the canonical words, the three excluded - and once the chain holds block H every
// seat draws the same new seating from the census at H; it forms epoch 0 of its own scope, threshold seats attest it, its shares sign (the
// settlement), and the page takes the reseat from the seats' signed answers. Plus: a node named by only two words stays in the draw, one seat
// with a fast clock alone cannot trigger, attempts stop at 64, and a reseat waits for the block at H and the roll guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, STALL_ATTEMPTS_MOST } from '../src/dkg.js';
import { keyEpochSlotStart } from '../src/key-epochs.js';
import { createEarlyReseat } from '../src/early-reseat-seat.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { epochId } from '../../arena-protocol/src/dkg.js';
import { claimKeyAttestationId, claimKeyIsAttested } from '../../arena-protocol/src/claim-key.js';
import { signShare340, aggregate340 } from '../../arena-protocol/src/frost-bip340.js';
import { nonceGenerate } from '../../arena-protocol/src/frost.js';
import { makeStalled, reseatTrigger, reseatChecks, reseatScopeBase, reseatFaultsOf, reseatPlainEpochId } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x3b);   // a game every census entry hosts (the draw's eligibility)
import { earlyReseatOf } from '../../arena-client/src/committee.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000, STALL = 30 * 60000;
const K5 = { needed: 5 };
const RID = new Uint8Array(32).fill(0x45);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa7));
const verify = (s, m, k) => schnorr.verify(s, m, k);
const b32 = (n) => new Uint8Array(32).fill(n);
const CONTRACT = {
  networkId: NETWORK_ID_REGTEST, configHash: b32(1), censusConfirmations: 1, gameVerifySlots: 7, settlementSlots: 7, protocolVersion: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: b32(9), committeeTimeMs: 0n, randomnessRule: 'bitcoin-block-hash', startTimeMs: 1n, entryCloseMs: 2n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
  federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'],
  donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000, censusRoot: b32(2),
  stakeMsat: 1000n, bondMinSats: 50000n, blockTicks: 4920, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [], roundIndex: 12,
};

/**
 * Fourteen seats: 0-3 the table members on the new code, 4 the outside member answering 500, 5-6 outside members on 2026.1.9.31 (no key
 * epochs, no early reseat - modelled as silent to everything new), 7-13 our other seats. Each seat: a Round, an early-reseat keeper, a Dkg
 * whose epochOf is the keeper's (a reseat seating's key is epoch 0 of its own scope). One fetcher serves /dkg*, /claim-key-stalled, /reseat.
 */
function network({ size = 14, outside = [4, 5, 6], chain }) {
  const clock = { now: 1_000_000 };
  const seats = [];
  const silent = new Set(outside);
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (silent.has(i)) return new Response('no answer', { status: i === 4 ? 500 : 404 });
    const { dkg: d, er } = seats[i];
    if (u.pathname === '/claim-key-stalled') return Response.json(er.wordsAnswer(u.searchParams.get('table')));
    if (u.pathname === '/reseat') return Response.json(er.reseatAnswer(u.searchParams.get('table')));
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})['x-arena-deal-sig'] || null);
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const held = d.round.epoch(epoch);
      return held && held.mine ? new Response(held.mine, { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') { const a = await d.answerProposal(epoch, String(o.body)); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-attempts') { const a = d.attemptsBytes(epoch); return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 }); }
    if (u.pathname === '/dkg-agreement') { const a = d.agreementBytes(epoch); return a.ok ? new Response(a.bytes) : new Response(a.why, { status: 409 }); }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < size; i++) {
    const round = new Round(openStore(':memory:'));
    const tip = { h: chain.tips[i] ?? 100 };
    const er = createEarlyReseat({ db: round.db, me: round.pubkey, sign: (d) => schnorr.sign(d, round.identity.secret), verify, fetcher: fetcherOf(i),
      seats: () => Array.from({ length: size }, (_, j) => `http://n${j}`).filter((_, j) => j !== i),
      tipHeight: async () => tip.h, blockHashAt: async (h) => (h <= tip.h ? chain.hashAt(h) : null), blockTimeAt: async (h) => chain.timeAt(h),
      censusEntriesAt: async (nid, h) => chain.censusAt(h), fromMs: chain.fromMs, log: () => {} });
    const dkg = new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE,
      now: () => clock.now, epochOf: (nodes) => er.epochOf(nodes) });
    seats.push({ round, er, dkg, tip });
  }
  const keys = seats.map((s) => s.round.pubkey);
  const hexOf = (i) => toHex(keys[i]);
  const peersOf = (i, members) => members.filter((j) => j !== i).map((j) => `http://n${j}`);
  const runAll = async (members, nodes, live = members) => { for (const i of live) await seats[i].dkg.run(nodes, peersOf(i, members), K5); };
  return { seats, keys, hexOf, clock, silent, runAll, size };
}

const sortedHex = (l) => l.map((k) => (typeof k === 'string' ? k : toHex(k))).sort();
function census(keys) {
  return keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], spent: false }));
}
function chainOf({ tips = [], fromMs = 0, census: c = () => [] } = {}) {
  const ch = { tips, fromMs, early: false, hashAt: (h) => toHex(Uint8Array.from(Buffer.from(String(h).padStart(64, '0'), 'hex'))), censusAt: c };
  ch.timeAt = (h) => (ch.early ? fromMs - 1 : fromMs + h);   // `early`: block h is before the roll guard
  return ch;
}

function signs(helds) {
  const groupPublicKey = helds[0].pool.groupPublicKey;
  const message = rand(32);
  const nonces = helds.map((h) => ({ hiding: nonceGenerate(rand(32), h.signerNode.share), binding: nonceGenerate(rand(32), h.signerNode.share) }));
  const commitments = helds.map((h, i) => ({ id: h.signerNode.id, hiding: curve.pointFromScalar(nonces[i].hiding), binding: curve.pointFromScalar(nonces[i].binding) }));
  const shares = helds.map((h, i) => signShare340({ id: h.signerNode.id, share: h.signerNode.share, groupPublicKey, nonces: nonces[i], message, commitments, curve }));
  const sig = aggregate340({ commitments, message, groupPublicKey, shares, curve });
  return schnorr.verify(sig.signature, message, groupPublicKey.subarray(1));
}

test('the trigger (rules 3-4): f+1 = 3 of 7 words, H from the canonical lowest-key words rounded up to 6, excluded only when f+1 name it; one word alone triggers nothing', () => {
  const ids = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
  const pk = ids.map((s) => toHex(schnorr.getPublicKey(s)));
  const nodes = [...pk].sort();
  const word = (i, tip, absent) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip, nodes, absent, signer: pk[i] }, (d) => schnorr.sign(d, ids[i]));
  const out = [pk[4], pk[5], pk[6]];
  assert.equal(reseatFaultsOf(7) + 1, 3);
  // one seat with a fast clock alone: no trigger
  assert.equal(reseatTrigger([word(0, 101, out)], { anchor: ANCHOR, nodes, verify }).ok, false);
  assert.equal(reseatTrigger([word(0, 101, out), word(1, 102, out)], { anchor: ANCHOR, nodes, verify }).ok, false, 'two words: f, not f+1');
  const four = [0, 1, 2, 3].map((i) => word(i, 100 + i * 7, out));
  const t = reseatTrigger(four, { anchor: ANCHOR, nodes, verify });
  assert.equal(t.ok, true);
  const canon = [0, 1, 2, 3].map((i) => pk[i]).sort().slice(0, 3);
  assert.deepEqual(t.canonical.map((w) => w.signer), canon, 'the canonical set: the three lowest signer keys');
  const top = Math.max(...four.filter((w) => canon.includes(w.signer)).map((w) => w.tip));
  assert.equal(t.H, Math.ceil(top / 6) * 6);
  assert.deepEqual(t.excluded, [...out].sort());
  // the same at a seat holding the words in another order, and at one holding a fourth word (H from the canonical set only)
  assert.deepEqual(reseatTrigger([...four].reverse(), { anchor: ANCHOR, nodes, verify }), t);
  // a node named by only two of the canonical words stays in the draw
  const lowest = [0, 1, 2, 3].sort((a, b) => (pk[a] < pk[b] ? -1 : 1));
  const partly = lowest.map((i, n) => word(i, 100, n === 0 ? [pk[4], pk[5]] : out));
  const t2 = reseatTrigger(partly, { anchor: ANCHOR, nodes, verify });
  assert.deepEqual(t2.excluded, [pk[4], pk[5]].sort(), 'pk6 named by 2 of the 3 canonical words: not left out');
  // a forged word (wrong signer key, a node outside the seating, another table) is not counted
  const forged = { ...word(0, 100, out), signer: pk[1] };
  assert.equal(reseatTrigger([forged, word(2, 100, out), word(3, 100, out)], { anchor: ANCHOR, nodes, verify }).ok, false);
  assert.equal(reseatTrigger(four, { anchor: toHex(b32(1)), nodes, verify }).ok, false, 'another table');
  console.log(`  FACTS: f+1 = 3 of 7; H = ${t.H} (top tip ${top}); excluded ${t.excluded.length}; partly-named: ${t2.excluded.length} excluded`);
});

test('#4449 live case: the slot\'s key epoch of the 7-seat table FAILS at the four members after 30 min (attempts stop), STALLED words trigger at every seat alike, the draw at H leaves the three outside members out, the new seating forms its own key, threshold attests it, it signs, and the page takes the reseat', async () => {
  const tips = [101, 103, 99, 104];
  let entries = null;
  const chain = chainOf({ tips, fromMs: 0, census: () => entries });
  const net = network({ chain });
  entries = census(net.keys);
  const old = [0, 1, 2, 3, 4, 5, 6];
  const S = old.map((i) => net.keys[i]);
  const members = [0, 1, 2, 3];
  // THE SLOT'S KEY EPOCH OPENED AT THE FOUR (#4450 trigger); the three outside members never deal or sign. kanban #6202 (ruling 22024): its
  // number and start are the running slot's, so the clock is inside one
  const keyEpoch = 100, clockMs = keyEpochSlotStart(keyEpoch);
  net.clock.now = clockMs + 1000;
  for (const i of members) assert.equal(net.seats[i].dkg.openKeyEpoch(S, keyEpoch, clockMs).ok, true);
  for (let s = 0; s < 3; s++) { await net.runAll(old, S, members); net.clock.now += 1000; }
  net.clock.now = clockMs + DEADLINE;
  for (let s = 0; s < 6; s++) { await net.runAll(old, S, members); net.clock.now += WINDOW; }
  for (const i of members) assert.equal(net.seats[i].dkg.signerNodeFor(S).ok, false, 'four of seven cannot form t = 5');
  assert.equal(net.seats[0].dkg.stalledOf(S).ok, false, 'not failed before 30 min');
  // 30 MINUTES AFTER D: FAILED, attempts stop
  net.clock.now = clockMs + DEADLINE + STALL;
  await net.runAll(old, S, members);
  const e1 = net.seats[0].dkg.epochFor(S).epochId;
  const rows = () => net.seats[0].round.dkgAttempts(e1).length;
  const before = rows();
  // one attempt window more, all of it inside the slot (a slot is the 30 minutes an epoch has for its attempts, ruling 22024)
  for (let s = 0; s < 4; s++) { net.clock.now += WINDOW / 4; await net.runAll(old, S, members); }
  assert.equal(net.seats[0].dkg.keyEpochOf(S), keyEpoch, 'still the running slot');
  assert.equal(rows(), before, 'no attempt row after FAILED (no proposal, SIGN or ABANDON)');
  const said = await net.seats[0].dkg.run(S, [], K5);
  assert.equal(said.failed, true);
  const outside = [4, 5, 6].map(net.hexOf).sort();
  for (const i of members) {
    const st = net.seats[i].dkg.stalledOf(S);
    assert.equal(st.ok, true, st.why);
    assert.equal(st.keyEpoch, keyEpoch);
    assert.deepEqual(st.absent, outside, `seat ${i}: the three outside members did not take part`);
  }
  // THE WORDS: each member signs once, at its tip
  for (const i of members) {
    const w = await net.seats[i].er.signWord({ anchorHex: ANCHOR, nodes: S, stall: net.seats[i].dkg.stalledOf(S) });
    assert.ok(w && w.tip === tips[i]);
  }
  // EVERY OF OUR SEATS pulls the words and evaluates; the block at H is not there yet: waiting
  const ours = [0, 1, 2, 3, 7, 8, 9, 10, 11, 12, 13];
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: S.map(toHex), drawn: S, slots: 7 };
  let H = null;
  for (const i of ours) {
    net.seats[i].er.takeWords(await net.seats[i].er.pull(ANCHOR), ctx);
    const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.equal(e.waiting, true, `seat ${i}: ${e.why}`);
    H = H ?? e.H;
    assert.equal(e.H, H, 'one H at every seat');
  }
  const lowest3 = members.map((i) => net.hexOf(i)).sort().slice(0, 3);
  assert.equal(H, Math.ceil(Math.max(...members.filter((i) => lowest3.includes(net.hexOf(i))).map((i) => tips[i])) / 6) * 6);
  // THE ROLL GUARD: block H before the activation -> still waiting
  chain.early = true;
  for (const s of net.seats) s.tip.h = H;
  assert.equal((await net.seats[7].er.evaluate(ctx, CONTRACT)).waiting, true, 'block H before EARLY_RESEAT_FROM_MS');
  // RULED #4456 (comment 13617): the date guards only tables below 40 - a table of protocol 40 reseats before it (no date read). Seat 7's
  // reseat made so is the one the others then draw after the date (same words, same H): it stands in for seat 7's below-40 evaluation
  const e40 = await net.seats[7].er.evaluate(ctx, { ...CONTRACT, protocolVersion: 40 });
  assert.ok(e40.reseated, `a 40 table waited for the date: ${e40.why}`);
  chain.early = false;
  // THE CHAIN HOLDS H: every seat draws the same new seating, the three outside members left out
  const recs = [];
  for (const i of ours) {
    const e = i === 7 ? e40 : await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.ok(e.reseated, `seat ${i}: ${e.why}`);
    recs.push(JSON.stringify(e.reseated));
  }
  assert.equal(new Set(recs).size, 1, 'every seat keeps the same reseat');
  const rec = JSON.parse(recs[0]);
  assert.deepEqual(rec.excluded, outside);
  assert.equal(rec.seated.settlement.length, 7);
  for (const k of outside) assert.ok(!rec.seated.settlement.includes(k) && !rec.seated.game.includes(k));
  assert.equal((await net.seats[0].er.evaluate(ctx, CONTRACT)).reseated, undefined, 'kept once, never drawn again');
  // THE NEW SEATING'S KEY: epoch 0 of its own scope (table + H), formed by the seven, threshold attests it, it signs
  const newIdx = rec.seated.settlement.map((k) => net.keys.findIndex((x) => toHex(x) === k));
  const N = newIdx.map((i) => net.keys[i]);
  const scoped = net.seats[newIdx[0]].dkg.epochFor(N).epochId;
  assert.notEqual(toHex(scoped), toHex(epochId(N)), 'its key scope is not the plain epoch id of those members');
  assert.equal(toHex(scoped), toHex(reseatScopeBase(N, ANCHOR, H)));
  for (let s = 0; s < 3; s++) { await net.runAll(newIdx, N); net.clock.now += 1000; }
  net.clock.now += DEADLINE;
  for (let s = 0; s < 12 && !newIdx.every((i) => net.seats[i].dkg.signerNodeFor(N).ok); s++) { await net.runAll(newIdx, N); await net.runAll(newIdx, N); net.clock.now += WINDOW / 2; }
  const helds = newIdx.map((i) => net.seats[i].dkg.signerNodeFor(N));
  for (const h of helds) assert.equal(h.ok, true, h.why);
  const claimPk = helds[0].pool.groupPublicKey;
  for (const h of helds) assert.equal(toHex(h.pool.groupPublicKey), toHex(claimPk), 'one key');
  const signatures = newIdx.map((i) => ({ signerNodePubkey: net.keys[i],
    signature: schnorr.sign(claimKeyAttestationId({ roundId: RID, claimPk, signerNodePubkey: net.keys[i] }), net.seats[i].round.identity.secret) }));
  const att = claimKeyIsAttested({ roundId: RID, claimPk, signatures, signerNodes: N, settlementSlots: 7, verify });
  assert.equal(att.ok, true, att.why);
  assert.equal(signs(helds.slice(0, 5)), true, 'five shares of the new key sign (the settlement)');
  // THE PAGE: each seat's GET /reseat answer carries its signature; threshold of the new seating stands, fewer does not
  const sigs = ours.map((i) => net.seats[i].er.reseatAnswer(ANCHOR)).map((a) => ({ node: a.node, sig: a.reseats[0].sig }));
  assert.equal(reseatChecks(rec, { anchor: ANCHOR, scope: 0, nodes: S, sigs, verify, slots: 7 }).ok, true);
  const four = sigs.filter((s) => rec.seated.settlement.includes(s.node)).slice(0, 4);
  assert.equal(reseatChecks(rec, { anchor: ANCHOR, scope: 0, nodes: S, sigs: four, verify, slots: 7 }).ok, false, 'four of seven signatures: not taken');
  const pageFetch = async (url) => { const u = new URL(url); const i = Number(u.hostname.slice(1)); if (net.silent.has(i)) return new Response('no', { status: 404 }); return Response.json(net.seats[i].er.reseatAnswer(u.searchParams.get('table'))); };
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes: Array.from({ length: 14 }, (_, j) => `http://n${j}`), fetcher: pageFetch, verify, base: S, drawn: S });
  assert.ok(taken, 'the page takes the reseat');
  assert.deepEqual(taken.seated.settlement, rec.seated.settlement);
  // a page whose seating is another one does not take it
  assert.equal(await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes: ['http://n0'], fetcher: pageFetch, verify, base: N, drawn: N }), null);
  console.log(`  FACTS: epoch 1 FAILED at ${members.length} members after ${STALL / 60000} min (rows frozen at ${before}); words tips ${tips.join(',')} -> H ${H}; `
    + `excluded ${outside.map((k) => k.slice(0, 8)).join(',')}; new seating ${newIdx.join(',')} key ${toHex(claimPk).slice(0, 16)} attested ${att.attested}/${att.needed}, signs; page took H ${taken.H}`);
});

test('attempts stop at 64 (rule 1): with the 30 minutes not yet run out, the 64th attempt FAILS the epoch', async () => {
  const chain = chainOf({});
  const net = network({ size: 7, outside: [4, 5, 6], chain });
  for (const s of net.seats) { s.dkg.stallMs = Infinity; s.dkg.windowMs = 1000; }
  const S = net.keys.slice(0, 7);
  const members = [0, 1, 2, 3];
  for (let s = 0; s < 3; s++) { await net.runAll([0, 1, 2, 3, 4, 5, 6], S, members); net.clock.now += 1000; }
  net.clock.now += DEADLINE;
  await net.runAll([0, 1, 2, 3, 4, 5, 6], S, members);
  assert.equal(net.seats[0].dkg.epochFailed(net.seats[0].dkg.epochFor(S).epochId), false, 'attempt < 64');
  net.clock.now += 16 * (1 + 2 + 4 + 8) * 1000;     // past attempt 64 on the 1 s schedule
  await net.runAll([0, 1, 2, 3, 4, 5, 6], S, members);
  assert.equal(STALL_ATTEMPTS_MOST, 64);
  for (const i of members) assert.equal(net.seats[i].dkg.epochFailed(net.seats[i].dkg.epochFor(S).epochId), true, `seat ${i} FAILED at attempt 64`);
});

test('fewer than threshold left after the exclusions: no reseat (the table stays VOID until its regular seating)', async () => {
  const ids = Array.from({ length: 7 }, () => schnorr.utils.randomSecretKey());
  const pk = ids.map((s) => schnorr.getPublicKey(s));
  const nodes = pk.map(toHex).sort();
  const out = pk.slice(3).map(toHex);
  const words = [0, 1, 2].map((i) => makeStalled({ anchor: ANCHOR, keyEpoch: 1, tip: 100, nodes, absent: out, signer: pk[i] }, (d) => schnorr.sign(d, ids[i])));
  const t = reseatTrigger(words, { anchor: ANCHOR, nodes, verify });
  assert.equal(t.ok, true);
  // a census of exactly these seven: four left out -> three seated, below 5
  const { drawReseat, reseatSeed } = await import('../../arena-protocol/src/early-reseat.js');
  const d = drawReseat({ entries: census(pk), contract: CONTRACT, excluded: t.excluded, seed: reseatSeed(ANCHOR, t.H, b32(7)) });
  assert.equal(d.ok, false);
  assert.match(d.why, /fewer than the threshold|census|no reseat/);
});

test('a running seat serves its words and reseats (GET /claim-key-stalled, GET /reseat) and keeps a reseat across a restart of its keeper', async () => {
  const { serve } = await import('../src/server.js');
  const d = await serve(openStore(':memory:'), { port: 0 });
  try {
    const at = (p) => fetch(`http://127.0.0.1:${d.port}${p}`);
    let r = await at(`/claim-key-stalled?table=${ANCHOR}`);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { words: [] });
    r = await at(`/reseat?table=${ANCHOR}`);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.reseats, []);
    assert.equal(j.node, toHex(d.round.pubkey));
    assert.equal((await at('/reseat?table=zz')).status, 400);
  } finally { await d.close(); }
  // the keeper reads its reseats back from the store: the key scope of a reseat seating survives a restart
  const db = openStore(':memory:');
  const me = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
  const nodes = Array.from({ length: 7 }, (_, i) => b32(0x20 + i));
  db.exec(`CREATE TABLE IF NOT EXISTS early_reseats (anchor TEXT NOT NULL, h INTEGER NOT NULL, scope INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (anchor, h))`);
  db.prepare('INSERT INTO early_reseats (anchor, h, scope, body) VALUES (?, ?, ?, ?)').run(ANCHOR, 120, 0,
    JSON.stringify({ anchor: ANCHOR, scope: 0, H: 120, seated: { game: nodes.map(toHex), settlement: nodes.map(toHex) } }));
  const er = createEarlyReseat({ db, me, sign: () => new Uint8Array(64), verify });
  assert.equal(toHex(er.epochOf(nodes)), toHex(reseatScopeBase(nodes, ANCHOR, 120)));
  assert.equal(toHex(er.epochOf(nodes.slice(1))), toHex(epochId(nodes.slice(1))), 'any other committee: its plain epoch id');
  // the page's copy of the plain epoch id is dkg.js epochId byte for byte
  for (const set of [nodes, nodes.slice(2), [...nodes].reverse()]) assert.equal(toHex(reseatPlainEpochId(set)), toHex(epochId(set)));
  assert.equal(toHex(reseatPlainEpochId(nodes.map(toHex))), toHex(epochId(nodes)));
  assert.equal(er.latest(ANCHOR).H, 120);
});

test('#4455 live 2026-12-06: every STALLED word was signed before the activation (H 165024, 01:11Z) - the draw moves to the first grid block at or past it (165090), every seat alike, the new seating forms its key and signs, and the page as live takes the reseat', async () => {
  const FROM = Date.UTC(2026, 11, 6, 9, 0, 0), ACT = 165087;   // testnet4: 165087 the first block at or past 09:00Z
  let entries = null;
  const asked = [];
  const chain = chainOf({ fromMs: FROM, census: (h) => { asked.push(h); return entries; } });
  chain.timeAt = (h) => FROM + (h - ACT) * 600000 + (h === 165085 ? 2 * 3600000 : 0);   // 165085 off the grid, its time past FROM: not D
  const net = network({ chain });
  entries = census(net.keys);
  const S = [0, 1, 2, 3, 4, 5, 6].map((i) => net.keys[i]);
  const members = [0, 1, 2, 3];
  const outside = [4, 5, 6].map(net.hexOf).sort();
  // THE WORDS AS LIVE: key epoch 0 FAILED at the four, each signed once at its tip before the activation (an old seat never signs again)
  // as live: three words at 165024, one at 165025 - the last from the member of the highest key (not in the canonical three)
  const top = members.reduce((m, i) => (net.hexOf(i) > net.hexOf(m) ? i : m), members[0]);
  const tips = members.map((i) => (i === top ? 165025 : 165024));
  for (const i of members) {
    net.seats[i].tip.h = tips[i];
    const w = await net.seats[i].er.signWord({ anchorHex: ANCHOR, nodes: S, stall: { keyEpoch: 0, absent: outside } });
    assert.ok(w && w.tip === tips[i]);
  }
  const ours = [0, 1, 2, 3, 7, 8, 9, 10, 11, 12, 13];
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: S.map(toHex), drawn: S, slots: 7 };
  for (const i of ours) net.seats[i].er.takeWords(await net.seats[i].er.pull(ANCHOR), ctx);
  const H = Math.ceil(Math.max(...members.map((i) => net.hexOf(i)).sort().slice(0, 3).map((k) => tips[members.find((i) => net.hexOf(i) === k)])) / 6) * 6;
  assert.equal(H, 165024);
  assert.ok(chain.timeAt(H) < FROM, 'block H is before the activation (the live freeze)');
  // BEFORE: tips up to 165089 - waiting (the old code waited here forever), H the words' at every seat
  for (const tip of [165030, 165084, 165089]) {
    for (const i of ours) {
      net.seats[i].tip.h = tip;
      const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
      assert.equal(e.waiting, true, `seat ${i} at ${tip}: ${e.why}`);
      assert.equal(e.H, H);
    }
  }
  assert.equal(asked.length, 0, 'no census read before the activation');
  // THE ACTIVATION PASSES: seats see different tips (165090, 165096, 165200) and all draw at D = 165090
  const recs = [];
  ours.forEach((i, n) => { net.seats[i].tip.h = [165090, 165096, 165200][n % 3]; });
  for (const i of ours) {
    const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.ok(e.reseated, `seat ${i} (tip ${net.seats[i].tip.h}): ${e.why}`);
    recs.push(JSON.stringify(e.reseated));
  }
  assert.equal(new Set(recs).size, 1, 'every seat keeps the same reseat');
  const rec = JSON.parse(recs[0]);
  assert.equal(rec.H, H, 'H (identity, key scope, what the page checks) stays the words\'');
  assert.equal(rec.drawAt, 165090);
  assert.equal(rec.blockHash, chain.hashAt(165090));
  assert.ok(asked.every((h) => h === 165090), `census read at D only (${[...new Set(asked)]})`);
  assert.deepEqual(rec.excluded, outside);
  for (const k of outside) assert.ok(!rec.seated.settlement.includes(k) && !rec.seated.game.includes(k));
  // THE NEW SEATING'S KEY (epoch 0 of scope table + H): formed, one key, attested, its shares sign
  const newIdx = rec.seated.settlement.map((k) => net.keys.findIndex((x) => toHex(x) === k));
  const N = newIdx.map((i) => net.keys[i]);
  assert.equal(toHex(net.seats[newIdx[0]].dkg.epochFor(N).epochId), toHex(reseatScopeBase(N, ANCHOR, H)));
  for (let s = 0; s < 3; s++) { await net.runAll(newIdx, N); net.clock.now += 1000; }
  net.clock.now += DEADLINE;
  for (let s = 0; s < 12 && !newIdx.every((i) => net.seats[i].dkg.signerNodeFor(N).ok); s++) { await net.runAll(newIdx, N); await net.runAll(newIdx, N); net.clock.now += WINDOW / 2; }
  const helds = newIdx.map((i) => net.seats[i].dkg.signerNodeFor(N));
  for (const h of helds) assert.equal(h.ok, true, h.why);
  const claimPk = helds[0].pool.groupPublicKey;
  for (const h of helds) assert.equal(toHex(h.pool.groupPublicKey), toHex(claimPk), 'one key');
  const signatures = newIdx.map((i) => ({ signerNodePubkey: net.keys[i],
    signature: schnorr.sign(claimKeyAttestationId({ roundId: RID, claimPk, signerNodePubkey: net.keys[i] }), net.seats[i].round.identity.secret) }));
  const att = claimKeyIsAttested({ roundId: RID, claimPk, signatures, signerNodes: N, settlementSlots: 7, verify });
  assert.equal(att.ok, true, att.why);
  assert.equal(signs(helds.slice(0, 5)), true, 'five shares of the new key sign (the settlement)');
  // THE PAGE AS LIVE (reseatChecks / earlyReseatOf unchanged): takes it with threshold signatures
  const pageFetch = async (url) => { const u = new URL(url); const i = Number(u.hostname.slice(1)); if (net.silent.has(i)) return new Response('no', { status: 404 }); return Response.json(net.seats[i].er.reseatAnswer(u.searchParams.get('table'))); };
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes: Array.from({ length: 14 }, (_, j) => `http://n${j}`), fetcher: pageFetch, verify, base: S, drawn: S, now: Date.now() + 60000 });
  assert.ok(taken, 'the page takes the reseat');
  assert.deepEqual(taken.seated.settlement, rec.seated.settlement);
  console.log(`  FACTS: words tips ${tips.join(',')} (before ${new Date(FROM).toISOString()}) -> H ${H}, drawn at ${rec.drawAt} at all ${ours.length} seats; `
    + `excluded ${outside.map((k) => k.slice(0, 8)).join(',')}; key ${toHex(claimPk).slice(0, 16)} attested ${att.attested}/${att.needed}, signs; page took H ${taken.H}`);
});
