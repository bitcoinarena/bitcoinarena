// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FORFEIT THE RULES DEMAND IS NO OFFENCE (kanban #6262, RULED 2026-12-25; forfeit-reason.js). A judge that never held the round asks its seats why one of them signed
// FORFEIT over a run that replays: a justification proves itself and clears the signer, whoever hands it; guilty needs four of the seven seats' signed word that they hold
// none; with neither it says nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { createProofJudge } from '../src/proof-judge.js';
import { askForfeitReason, checkForfeitReason, forfeitReasonHere, forfeitVerdict, forkAtSeats, noneDigest } from '../src/forfeit-reason.js';
import { coreForRound } from '../src/arbiter.js';
import { replay } from '../src/replay.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { decodeCheckpoint, encodeCheckpoint, checkpointId, joinSigned, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { SIGNED_RECEIPT_BYTES, decodeCheckpointReceipt, splitSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { copiedRound, playedRound, accuse, b32, SEED, HOSTED, BOND } from './forfeit-round.js';

const onOf = (w, player) => { const contract = decodeRoundContract(new Uint8Array(w.seats[0].get(w.rid).contract));
  return { roundId: w.rid, entryId: player.eid, contract, committee: w.seats.map((s) => s.pubkey), sharedWorld: coreForRound(contract, w.rid, HOSTED).world.sharedWorld }; };
/** What a seat's own record says, as its door reads it (server.js forfeitHere). */
const doorOf = (w, player, seat, signedForfeit = false) => forfeitReasonHere({ round: seat, ...onOf(w, player), signedForfeit });
/** The seats' doors: seat number -> async () => what its door answers. */
const doors = (w, player, answers) => async (url) => {
  const u = new URL(url), n = Number(u.hostname.slice(1)), seat = w.seats[n], said = answers[n] ? await answers[n]() : null;
  if (!said) return new Response('', { status: 404 });
  if (said.reason) return new Response(JSON.stringify(said));
  if (!said.none) return new Response(said.why, { status: 409 });
  const key = said.by || seat;
  return new Response(JSON.stringify({ none: { node: toHex(seat.pubkey), sig: toHex(schnorr.sign(noneDigest({ roundId: w.rid, entryId: player.eid, node: seat.pubkey, ask: fromHex(said.ask || u.searchParams.get('ask')) }), key.identity.secret)) } }));
};
/** A judge that never held the round: `answers` its seats' doors, `handed` the justifications handed to it. */
function judge(w, player, { answers = [], handed = [] }) {
  const committee = w.seats.map((s) => s.pubkey);
  return createProofJudge({ committeeOf: () => ({ ok: true, committee }), censusOf: () => ({ ok: true, entries: committee.map((pubkey) => ({ pubkey, ...BOND, advert: {} })) }),
    coreOf: (c, r) => coreForRound(c, r, HOSTED), beaconOf: () => ({ ok: true, hash: b32(1) }), replayRunOf: () => async (form, e, o) => replay(form, e, { ...o, seedWord: SEED }),
    forfeitOf: (f) => forfeitVerdict({ contract: f.contract, own: () => handed, check: (reason) => checkForfeitReason(reason, f),
      asked: () => askForfeitReason({ ...f, seats: committee.map((k, i) => ({ key: toHex(k), url: `http://s${i}` })), fetchFn: doors(w, player, answers), totalMs: 5000 }) }) });
}
const none = async () => ({ none: true });

for (const [what, make] of [['a copied run (13D)', () => { const w = copiedRound(); return { w, player: w.copy }; }], ['two marks at one tick (13B)', () => { const w = playedRound({ forks: true }); return { w, player: w.player }; }]]) {
  test(`${what}: the accused, another seat or a stranger clears the signer, and silence never convicts it`, async () => {
    const { w, player } = make(), [accused, second] = w.seats, proof = accuse(w, accused, player);
    const said = await doorOf(w, player, accused, true);
    assert.ok(said.reason, `the seat that signed can show why: ${said.why}`);
    for (const [who, on] of [['the accused', { answers: [async () => said] }], ['another seat', { answers: [null, () => doorOf(w, player, second)] }], ['a stranger', { handed: [said.reason] }]]) {
      const v = await judge(w, player, on)(proof);
      assert.equal(v.verdict, false, `${who}: ${v.why}`);
      assert.match(v.why, /the FORFEIT is the rules'/);
    }
    // whatever else is said beside it
    assert.equal((await judge(w, player, { answers: [none, none, none, none, none, none, async () => said] })(proof)).verdict, false);
    assert.equal((await judge(w, player, {})(proof)).verdict, undefined);
    assert.equal((await judge(w, player, { answers: [null, none, none, none] })(proof)).verdict, undefined);
    // no honest seat that held the round ever signs that it holds none
    for (const s of w.seats) assert.equal((await doorOf(w, player, s)).none, undefined);
  });
}

test('a FORFEIT no rule demands: guilty on four seats\' signed word, undefined on three, on the accused\'s own, on a wrong signature or an old answer', async () => {
  const w = playedRound(), { player } = w, proof = accuse(w, w.seats[0], player);
  for (const s of w.seats.slice(1)) assert.equal((await doorOf(w, player, s)).none, true, 'an honest seat holds none');
  assert.match((await doorOf(w, player, w.seats[0], true)).why, /signed FORFEIT/, 'the signer itself never says so');
  const guilty = await judge(w, player, { answers: [null, none, none, none, none] })(proof);
  assert.equal(guilty.verdict, true, guilty.why);
  assert.equal(guilty.held.offence, 'REPLAY_CONTRADICTS');
  const forged = async () => ({ none: true, by: w.seats[0] }), old = async () => ({ none: true, ask: toHex(b32(9)) });
  for (const answers of [[null, none, none, none], [none, none, none, none], [null, none, none, none, forged], [null, none, none, none, old]])
    assert.equal((await judge(w, player, { answers })(proof)).verdict, undefined);
});

// kanban #7621: the two chains part at a later parent, which demands FORFEIT only of a seat that holds receipts of both; two dishonest seats show the other chain to
// three honest seats and sign `none` themselves. Whether the two others hold the pair or never saw it, they do not convict the three
for (const held of [true, false]) test(`two chains from one later parent, shown to three seats: the two honest others ${held ? 'hold the pair unreceipted' : 'never saw it'}, and sign no "none"`, async () => {
  const w = playedRound(), { player } = w, [a, b] = player.laterFork();
  for (const s of w.seats.slice(0, 3)) { assert.ok(s.putForkPair({ a, b, receipted: true })); assert.ok(s.provenFork(w.rid, player.eid), 'the close signs FORFEIT on it'); }
  if (held) for (const s of w.seats.slice(3, 5)) assert.ok(s.putForkPair({ a, b, peer: 'http://s0' }));
  // server.js forfeitHere: the seat's own record, then the pairs the others hold; the dishonest seats 5 and 6 hang
  const asked = [], fetchFn = async (url, { signal }) => { const u = new URL(url), n = Number(u.hostname.slice(1)); asked.push(n);
    if (n > 4) return new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); });
    const f = w.seats[n].equivocation(w.rid, player.eid); return f.length ? new Response(Buffer.concat(f.flatMap((x) => [Buffer.from(x.stored), Buffer.from(x.offered)]))) : new Response(null, { status: 204 }); };
  const door = (n) => async () => { const said = await doorOf(w, player, w.seats[n], n < 3);
    return said.none && await forkAtSeats({ round: w.seats[n], roundId: w.rid, entryId: player.eid, urls: w.seats.map((_, i) => `http://s${i}`).filter((_, i) => i !== n), fetchFn, totalMs: 300 }) ? { why: 'a pair' } : said; };
  const answers = [0, 1, 2, 3, 4].map(door).concat(none, none);
  for (const accused of w.seats.slice(0, 3)) { const v = await judge(w, player, { answers })(accuse(w, accused, player)); assert.equal(v.verdict, undefined, v.why); }
  assert.equal(asked.length > 0, !held);
  if (!held) for (const s of w.seats.slice(3, 5)) assert.equal(s.equivocation(w.rid, player.eid).length, 1, 'kept');
});
test('a seat\'s word that it holds a fork counts only with the player\'s signatures on two marks: a false FORFEIT is still convicted', async () => {
  const w = playedRound(), { player } = w, [a, b] = player.laterFork(), forged = b.slice(); forged[forged.length - 1] ^= 1;
  const serve = (bytes) => async () => new Response(Buffer.from(bytes)), at = (fetchFn) => forkAtSeats({ round: w.seats[3], roundId: w.rid, entryId: player.eid, urls: ['http://s0', 'http://s1'], fetchFn, totalMs: 300 });
  for (const bytes of [[...a, ...forged], [...a, ...a], [...a], Buffer.alloc(4096)]) assert.equal(await at(serve(bytes)), false);
  assert.equal(await at(async () => { throw new Error('down'); }), false);
  assert.equal(w.seats[3].equivocation(w.rid, player.eid).length, 0);
  const v = await judge(w, player, { answers: [null, none, none, none, () => doorOf(w, player, w.seats[4])] })(accuse(w, w.seats[0], player));
  assert.equal(v.verdict, true, v.why);
});
test('a justification handed in after the verdict turns it: nothing more is signed on that proof', async () => {
  const w = playedRound({ forks: true }), { player } = w, proof = accuse(w, w.seats[0], player), handed = [];
  const j = judge(w, player, { answers: [null, none, none, none, none], handed });   // four seats that lie
  assert.equal((await j(proof)).verdict, true);
  handed.push((await doorOf(w, player, w.seats[0], true)).reason);
  assert.equal((await j(proof)).verdict, false);
  assert.ok(j.forfeitAsked(toHex(w.rid), toHex(player.eid)), 'the judge knows the entry, so its door takes a justification for it');
});

test('what is no justification: marks another key signed, another entry\'s, one mark twice, a run without the seats\' receipts or one received later', async () => {
  const f = playedRound({ forks: true }), fork = (await doorOf(f, f.player, f.seats[0])).reason, on = onOf(f, f.player);
  assert.equal((await checkForfeitReason(fork, on)).ok, true);
  const c = { ...decodeCheckpoint(splitSigned(fromHex(fork.marks[0])).body), stateHash: b32(0xab) };
  const foreign = toHex(joinSigned(encodeCheckpoint(c), ed25519.sign(checkpointId(c), b32(0x66))));
  for (const marks of [[fork.marks[0], foreign], [fork.marks[0], fork.marks[0]], [fork.marks[0]]]) assert.equal((await checkForfeitReason({ ...fork, marks }, on)).ok, false);
  assert.equal((await checkForfeitReason(fork, { ...on, entryId: b32(1) })).ok, false);

  const w = copiedRound(), copy = (await doorOf(w, w.copy, w.seats[0])).reason, by = onOf(w, w.copy);
  const ok = await checkForfeitReason(copy, by);
  assert.equal(ok.ok, true, ok.why);
  // only two of the seven seats' receipts on the other run: no threshold ever received it
  assert.match((await checkForfeitReason({ ...copy, of: { ...copy.of, receipts: toHex(receiptsOf(fromHex(copy.of.receipts), w.seats.slice(0, 2))) } }, by)).why, /carries no 5 receipts/);
  // the original is not the copy of its copy
  const turned = { kind: 'copy', entry: copy.of.entry, run: { transcript: copy.of.transcript, receipts: copy.of.receipts }, of: { entry: copy.entry, ...copy.run } };
  assert.match((await checkForfeitReason(turned, { ...by, entryId: w.original.eid })).why, /0 seats signed that the other run was received earlier/);
  assert.match((await doorOf(w, w.original, w.seats[0])).why, /do not say who came first/, 'and a seat asked about the original says neither');
  assert.match((await checkForfeitReason(copy, { ...by, sharedWorld: [] })).why, /no rule against copied runs/);
});

/** Of concatenated signed receipts, the ones of `seats`. */
function receiptsOf(bytes, seats) {
  const keys = new Set(seats.map((s) => toHex(s.pubkey))), out = [];
  for (let at = 0; at < bytes.length; at += SIGNED_RECEIPT_BYTES) { const one = bytes.subarray(at, at + SIGNED_RECEIPT_BYTES); if (keys.has(toHex(decodeCheckpointReceipt(splitSignedReceipt(one).body).nodePubkey))) out.push(one); }
  return new Uint8Array(Buffer.concat(out));
}
