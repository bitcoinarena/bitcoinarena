// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FORMED CLAIM KEY THAT NEVER GETS THRESHOLD ATTESTATIONS IS STALLED TOO (kanban #4470, spec ruling #4470 comment 13636; #4449, #4455).
//
// The live case (2026-12-06, table 86baea2b): the key formed among five of the seven members, one of the five an outside node on 2026.1.9.31
// that never attests - four of the five attestations a page needs, for hours - and the epoch never FAILED, so #4455 signed no STALLED word.
// Here, fourteen seats in one process (the #4455 harness): seats 0-3 ours, seat 4 the outside holder (deals and signs the DKG, never attests),
// seats 5-6 outside and silent. After 30 minutes below threshold each of the four signs STALLED (unattested) naming seat 4; f+1 words trigger at
// every seat alike, seat 4 is left out, the new seating forms its own key, threshold attests it, five shares sign (the settlement), and the page
// takes the reseat. Plus: a key that reaches threshold attests at minute 29 signs nothing; one member alone seeing 4 attests triggers nothing;
// a seat still on 2005131ad reads the same trigger from these words (the kind is beside the signed bytes); a key attested at one seat after the
// words and before H no longer stops the reseat there (kanban #5371, spec ruling #5370 comment 16021, correcting 13636 (1)(ii)).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg } from '../src/dkg.js';
import { createEarlyReseat, UNATTESTED_MS } from '../src/early-reseat-seat.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { encodeClaimKeyAttestation, claimKeyAttestationId, claimKeyIsAttested } from '../../arena-protocol/src/claim-key.js';
import { signShare340, aggregate340 } from '../../arena-protocol/src/frost-bip340.js';
import { nonceGenerate } from '../../arena-protocol/src/frost.js';
import { reseatTrigger, reseatChecks, reseatScopeBase, stalledValid } from '../../arena-protocol/src/early-reseat.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { earlyReseatOf } from '../../arena-client/src/committee.js';

const NEXTBLOCK_GAME_ID = new Uint8Array(32).fill(0x3b);
const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };
const RID = new Uint8Array(32).fill(0x47);
const RID_HEX = toHex(RID);
const ANCHOR = toHex(new Uint8Array(32).fill(0xa8));
const verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } };
const b32 = (n) => new Uint8Array(32).fill(n);
const MIN = 60000;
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
 * Fourteen seats: 0-3 ours (table members), 4 the outside HOLDER (takes part in the DKG, answers GET /claim-key 409 - "attests nothing"),
 * 5-6 outside and silent to everything, 7-13 our other seats. `attests` the set of seats whose GET /claim-key answers (a test changes it).
 */
function network({ size = 14, chain }) {
  const clock = { now: 1_000_000 };
  const seats = [];
  const silent = new Set([5, 6]);
  const attests = new Set([0, 1, 2, 3, 7, 8, 9, 10, 11, 12, 13]);
  const roundNodes = new Map();   // round hex -> the committee its key is of
  const fetcherOf = () => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    if (silent.has(i)) return new Response('no answer', { status: 404 });
    const { dkg: d, er, round } = seats[i];
    if (u.pathname === '/claim-key') {
      if (!attests.has(i)) return new Response('this signer node holds no claim key for that round yet', { status: 409 });
      const rid = u.searchParams.get('round');
      const held = d.signerNodeFor(roundNodes.get(rid) || [], { served: true });
      if (!held.ok) return new Response(held.why, { status: 409 });
      const a = { roundId: fromHex(rid), claimPk: held.pool.groupPublicKey, signerNodePubkey: round.pubkey };
      const body = encodeClaimKeyAttestation(a);
      const out = new Uint8Array(164); out.set(body, 0); out.set(schnorr.sign(claimKeyAttestationId(a), round.identity.secret), 100);
      return new Response(out, { headers: { 'x-claim-key-epoch': String(d.servedKeyEpochOf(roundNodes.get(rid))) } });
    }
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
      censusEntriesAt: async () => chain.censusAt(), fromMs: chain.fromMs, log: () => {} });
    const dkg = new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE,
      now: () => clock.now, epochOf: (nodes) => er.epochOf(nodes) });
    seats.push({ round, er, dkg, tip });
  }
  const keys = seats.map((s) => s.round.pubkey);
  const hexOf = (i) => toHex(keys[i]);
  const peersOf = (i, members) => members.filter((j) => j !== i).map((j) => `http://n${j}`);
  const runAll = async (members, nodes, live = members) => { for (const i of live) await seats[i].dkg.run(nodes, peersOf(i, members), K5); };
  const form = async (members, nodes, live = members) => {
    for (let s = 0; s < 3; s++) { await runAll(members, nodes, live); clock.now += 1000; }
    clock.now += DEADLINE;
    for (let s = 0; s < 14 && !live.every((i) => seats[i].dkg.signerNodeFor(nodes).ok); s++) { await runAll(members, nodes, live); await runAll(members, nodes, live); clock.now += WINDOW / 2; }
    return live.map((i) => seats[i].dkg.signerNodeFor(nodes));
  };
  return { seats, keys, hexOf, clock, silent, attests, roundNodes, runAll, form, size };
}

function census(keys) {
  return keys.map((k, i) => ({ txid: b32(0x80 + i), vout: 0, pubkey: k, bondSats: 50000n, height: 1, hostedGames: [NEXTBLOCK_GAME_ID], roles: ['game', 'settlement'], spent: false }));
}
function chainOf({ tips = [], fromMs = 0 } = {}) {
  const ch = { tips, fromMs, entries: null, hashAt: (h) => toHex(Uint8Array.from(Buffer.from(String(h).padStart(64, '0'), 'hex'))) };
  ch.censusAt = () => ch.entries;
  ch.timeAt = (h) => fromMs + h;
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

/** The old seating of seven: the key forms among 0-4 (5 of 7, threshold 5), 5 and 6 never take part. */
async function formedOld(net) {
  const old = [0, 1, 2, 3, 4, 5, 6];
  const S = old.map((i) => net.keys[i]);
  net.roundNodes.set(RID_HEX, S);
  const helds = await net.form(old, S, [0, 1, 2, 3, 4]);
  for (const h of helds) assert.equal(h.ok, true, h.why);
  const hs = net.seats[0].dkg.holdersOf(S);
  assert.equal(hs.ok, true, hs.why);
  assert.deepEqual(hs.holders, [0, 1, 2, 3, 4].map(net.hexOf).sort(), 'the key\'s holders: the five that formed it');
  return { S, claimPk: helds[0].pool.groupPublicKey, holders: hs.holders };
}
/** One watch pass of member i (server.js unattestedTable's call): ask the holders, count as a page, one attestStep. */
const pass = (net, i, { S, claimPk, holders }) => net.seats[i].er.attestPass({ anchorHex: ANCHOR, rid: RID, nodes: S, keyEpoch: 0, claimPk, holders,
  pairs: S.map((k, j) => ({ url: `http://n${j}`, key: toHex(k) })).filter((p) => p.key !== net.hexOf(i)), signerNodes: S, settlementSlots: 7,
  nowMs: net.clock.now, tip: net.seats[i].tip.h });

test('#4449/#4470 live case: a key formed among five with an outside holder that never attests - after 30 min the four sign STALLED (unattested), the reseat runs, the holder is left out, the new seating forms and attests its key, five shares sign, the page takes it', async () => {
  const tips = [101, 103, 99, 104];
  const chain = chainOf({ tips, fromMs: 0 });
  const net = network({ chain });
  chain.entries = census(net.keys);
  const k = await formedOld(net);
  const members = [0, 1, 2, 3];
  // THE WATCH: four of the five attest, every minute, 30 minutes
  const t0 = net.clock.now;
  for (let m = 0; m < 30; m++) {
    for (const i of members) {
      const p = await pass(net, i, k);
      assert.equal(p.stall, undefined, `seat ${i} minute ${m}: not stalled before 30 min`);
      assert.equal(p.count, 4, 'four of the five attest');
      assert.equal(p.needed, 5);
    }
    net.clock.now += MIN;
  }
  assert.equal(net.clock.now - t0, UNATTESTED_MS);
  const words = [];
  for (const i of members) {
    const p = await pass(net, i, k);
    assert.ok(p.stall, `seat ${i}: stalled after 30 min`);
    assert.equal(p.stall.kind, 'unattested');
    assert.deepEqual(p.stall.absent, [net.hexOf(4)], 'absent: the holder that never attested (the non-holders 5, 6 are no holders)');
    const w = await net.seats[i].er.signWord({ anchorHex: ANCHOR, nodes: k.S, stall: p.stall });
    assert.ok(w && w.tip === tips[i] && w.kind === 'unattested' && w.keyEpoch === 0);
    assert.equal(stalledValid(w, verify).ok, true);
    words.push(w);
  }
  // A SEAT STILL ON 2005131ad reads the same: the signed bytes are #4455's, the kind beside them decides nothing
  const plain = words.map(({ kind, ...w }) => w);
  const tNew = reseatTrigger(words, { anchor: ANCHOR, nodes: k.S, verify });
  const tOld = reseatTrigger(plain, { anchor: ANCHOR, nodes: k.S, verify });
  assert.equal(tNew.ok, true);
  assert.deepEqual({ H: tNew.H, ex: tNew.excluded, e: tNew.keyEpoch, base: tNew.base }, { H: tOld.H, ex: tOld.excluded, e: tOld.keyEpoch, base: tOld.base });
  assert.deepEqual(tNew.excluded, [net.hexOf(4)]);
  // EVERY OF OUR SEATS pulls the words and, once the chain holds H, draws the same reseat
  const ours = [0, 1, 2, 3, 7, 8, 9, 10, 11, 12, 13];
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: k.S.map(toHex), drawn: k.S, slots: 7 };
  for (const i of ours) {
    net.seats[i].er.takeWords(await net.seats[i].er.pull(ANCHOR), ctx);
    const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.equal(e.waiting, true, `seat ${i}: ${e.why}`);
    assert.equal(e.H, tNew.H);
  }
  for (const s of net.seats) s.tip.h = tNew.H;
  const recs = [];
  for (const i of ours) {
    const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.ok(e.reseated, `seat ${i}: ${e.why}`);
    recs.push(JSON.stringify(e.reseated));
  }
  assert.equal(new Set(recs).size, 1, 'every seat keeps the same reseat');
  const rec = JSON.parse(recs[0]);
  assert.deepEqual(rec.excluded, [net.hexOf(4)]);
  assert.ok(!rec.seated.settlement.includes(net.hexOf(4)) && !rec.seated.game.includes(net.hexOf(4)), 'the outside holder is left out');
  // THE NEW SEATING: epoch 0 of its own scope; its live members (the silent 5, 6 may be drawn again) form it, threshold attests it, it signs
  const newIdx = rec.seated.settlement.map((x) => net.keys.findIndex((y) => toHex(y) === x));
  const N = newIdx.map((i) => net.keys[i]);
  const live = newIdx.filter((i) => !net.silent.has(i));
  assert.ok(live.length >= 5, 'at least threshold of the new seating are live');
  assert.equal(toHex(net.seats[live[0]].dkg.epochFor(N).epochId), toHex(reseatScopeBase(N, ANCHOR, tNew.H)));
  const helds = await net.form(newIdx, N, live);
  for (const h of helds) assert.equal(h.ok, true, h.why);
  const claimPk = helds[0].pool.groupPublicKey;
  for (const h of helds) assert.equal(toHex(h.pool.groupPublicKey), toHex(claimPk), 'one key');
  const RID2 = new Uint8Array(32).fill(0x48);
  net.roundNodes.set(toHex(RID2), N);
  const signatures = live.map((i) => ({ signerNodePubkey: net.keys[i],
    signature: schnorr.sign(claimKeyAttestationId({ roundId: RID2, claimPk, signerNodePubkey: net.keys[i] }), net.seats[i].round.identity.secret) }));
  const att = claimKeyIsAttested({ roundId: RID2, claimPk, signatures, signerNodes: N, settlementSlots: 7, verify });
  assert.equal(att.ok, true, att.why);
  // and a member's own watch on the new key: attested, no word
  const nk = { S: N, claimPk, holders: net.seats[live[0]].dkg.holdersOf(N).holders };
  const p0 = await net.seats[live[0]].er.attestPass({ anchorHex: ANCHOR, rid: RID2, nodes: N, keyEpoch: 0, claimPk, holders: nk.holders,
    pairs: N.map((x, j) => ({ url: `http://n${newIdx[j]}`, key: toHex(x) })).filter((p) => p.key !== net.hexOf(live[0])), signerNodes: N, settlementSlots: 7, nowMs: net.clock.now });
  assert.equal(p0.attested, true, `the new key is attested by ${p0.count} of ${p0.needed}`);
  assert.equal(signs(helds.slice(0, 5)), true, 'five shares of the new key sign (the settlement)');
  // THE PAGE (committee.js earlyReseatOf, unchanged): takes the reseat with threshold signatures of the new seating
  const pageFetch = async (url) => { const u = new URL(url); const i = Number(u.hostname.slice(1)); if (net.silent.has(i)) return new Response('no', { status: 404 }); return Response.json(net.seats[i].er.reseatAnswer(u.searchParams.get('table'))); };
  const sigs = ours.map((i) => net.seats[i].er.reseatAnswer(ANCHOR)).map((a) => ({ node: a.node, sig: a.reseats[0].sig }));
  assert.equal(reseatChecks(rec, { anchor: ANCHOR, scope: 0, nodes: k.S, sigs, verify, slots: 7 }).ok, true);
  const taken = await earlyReseatOf({ anchorHex: ANCHOR, contract: CONTRACT, nodes: Array.from({ length: 14 }, (_, j) => `http://n${j}`), fetcher: pageFetch, verify, base: k.S, drawn: k.S, now: Date.now() + 60000 });
  assert.ok(taken, 'the page takes the reseat');
  assert.deepEqual(taken.seated.settlement, rec.seated.settlement);
  console.log(`  FACTS: old key ${toHex(k.claimPk).slice(0, 16)} attested 4/5 for 30 min; words tips ${tips.join(',')} kind unattested, absent ${net.hexOf(4).slice(0, 8)}; `
    + `H ${tNew.H} at all ${ours.length} seats; excluded ${rec.excluded.map((x) => x.slice(0, 8))}; new seating ${newIdx.join(',')} (${live.length} live) key ${toHex(claimPk).slice(0, 16)} attested ${att.attested}/${att.needed}, signs; page took H ${taken.H}`);
});

test('a key that reaches threshold attests at minute 29 signs no word; the watch starts again only when it falls short again', async () => {
  const net = network({ chain: chainOf({}) });
  const k = await formedOld(net);
  for (let m = 0; m < 29; m++) { for (const i of [0, 1, 2, 3]) assert.equal((await pass(net, i, k)).stall, undefined); net.clock.now += MIN; }
  net.attests.add(4);   // the fifth holder answers at minute 29
  for (const i of [0, 1, 2, 3]) assert.equal((await pass(net, i, k)).attested, true, '5 of 5: attested');
  net.attests.delete(4);
  net.clock.now += 2 * MIN;   // minute 31 from the first short pass: the count starts again from the pass after the threshold one
  for (const i of [0, 1, 2, 3]) { const p = await pass(net, i, k); assert.equal(p.stall, undefined, 'no word at minute 31'); assert.ok(p.short); }
  for (const i of [0, 1, 2, 3]) assert.equal(net.seats[i].er.wordsOf(ANCHOR).length, 0);
});

test('one member alone seeing only four attests (its own network) signs one word, which triggers nothing; a holder that attested once in the 30 min is not named absent', async () => {
  const net = network({ chain: chainOf({}) });
  const k = await formedOld(net);
  // member 0 alone cannot reach seat 3 and seat 4; the others see five attests
  net.attests.add(4);
  const blind = new Set([3, 4]);
  const lonely = (i) => net.seats[0].er.attestPass({ anchorHex: ANCHOR, rid: RID, nodes: k.S, keyEpoch: 0, claimPk: k.claimPk, holders: k.holders,
    pairs: k.S.map((x, j) => ({ url: `http://n${j}`, key: toHex(x) })).filter((p, j) => j !== 0 && !blind.has(j)), signerNodes: k.S, settlementSlots: 7, nowMs: net.clock.now });
  let p;
  for (let m = 0; m <= 30; m++) {
    if (m === 10) blind.delete(3);   // seat 3 answers once, at minute 10
    if (m === 11) blind.add(3);
    p = await lonely(0);
    for (const i of [1, 2, 3]) assert.equal((await pass(net, i, k)).attested, true);
    net.clock.now += MIN;
  }
  assert.ok(p.stall, 'member 0 sees four or fewer for 30 min');
  assert.deepEqual(p.stall.absent, [net.hexOf(4)], 'seat 3 attested once in those minutes: not absent');
  const w = await net.seats[0].er.signWord({ anchorHex: ANCHOR, nodes: k.S, stall: p.stall });
  assert.ok(w);
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: k.S.map(toHex), drawn: k.S, slots: 7 };
  for (const i of [0, 1, 2, 7]) {
    net.seats[i].er.takeWords(await net.seats[i].er.pull(ANCHOR), ctx);
    const e = await net.seats[i].er.evaluate(ctx, CONTRACT);
    assert.equal(e.reseated, undefined);
    assert.equal(e.waiting, undefined, `seat ${i}: one word is no trigger (${e.why})`);
  }
});

// kanban #5371 (spec ruling #5370 comment 16021): this case stopped the reseat at seat 0 (ruling 13636 (1)(ii)) - each seat's own view, so seats
// split (2026-12-17: 9 of 14 took reseat A). Now every seat holding the words takes the same reseat at H, whatever it saw of the old key since.
test('a key that reaches threshold attests at a seat after the words and before block H no longer stops the reseat there - both seats reseat alike', async () => {
  const chain = chainOf({ tips: [101, 102, 103, 104] });
  const net = network({ chain });
  chain.entries = census(net.keys);
  const k = await formedOld(net);
  for (let m = 0; m <= 30; m++) { for (const i of [0, 1, 2, 3]) await pass(net, i, k); net.clock.now += MIN; }
  for (const i of [0, 1, 2, 3]) { const p = await pass(net, i, k); assert.ok(p.stall); await net.seats[i].er.signWord({ anchorHex: ANCHOR, nodes: k.S, stall: p.stall }); }
  const ctx = { anchorHex: ANCHOR, seriesId: b32(3), roundIndex: 12, ownNodes: k.S.map(toHex), drawn: k.S, slots: 7 };
  for (const i of [0, 1, 2, 3, 7]) net.seats[i].er.takeWords(await net.seats[i].er.pull(ANCHOR), ctx);
  const t = reseatTrigger(net.seats[0].er.wordsOf(ANCHOR), { anchor: ANCHOR, nodes: k.S, verify });
  assert.equal(t.ok, true);
  // seat 0 sees the fifth holder attest at tip 105 < H; seat 1 never saw it: both reseat, the same reseat
  net.attests.add(4);
  net.seats[0].tip.h = 105;
  assert.equal((await pass(net, 0, k)).attested, true);
  net.attests.delete(4);
  for (const s of net.seats) s.tip.h = t.H;
  const r0 = (await net.seats[0].er.evaluate(ctx, CONTRACT)).reseated;
  const r1 = (await net.seats[1].er.evaluate(ctx, CONTRACT)).reseated;
  assert.ok(r0, 'seat 0 reseats though its key reached threshold before H (ruling 16021)');
  assert.ok(r1, 'seat 1 reseats');
  assert.deepEqual({ H: r0.H, excluded: r0.excluded, seated: r0.seated.settlement.map(toHex) }, { H: r1.H, excluded: r1.excluded, seated: r1.seated.settlement.map(toHex) }, 'one reseat at both seats');
});
