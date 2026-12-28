// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT TAKES A LATE OUTCOME ON, AND WHEN NOT (kanban #7117, ruling 19718): one real seat on a store on disk, its six peers doors of this test that answer
// GET /outcome-held with words this test signs - so each word can be short, forged, of another round, or another seat's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';
import { serve } from '../src/server.js';
import { openStore } from '../src/store.js';
import { DEADLINE_VOID_GRACE_MS } from '../src/game-market.js';
import { ownIntakeMs, saidNotHeld } from '../src/late-outcome.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { encodeAttestation, attestationBodyId } from '../../arena-protocol/src/attested.js';
import { outcomeHeldId, outcomeNotHeldId } from '../../arena-protocol/src/outcome-held.js';
import { GAME_MARKET_VERSION } from '../../arena-protocol/src/constants.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { testAttestedGame, attestorSign } from './plugins/sign.js';
import { testNow } from './test-clock.js';

process.env.ARENA_ATTESTED_SWEEP_MS = '100';
process.env.ARENA_LATE_OUTCOME_SWEEP_MS = '100';

const b32 = (n) => new Uint8Array(32).fill(n);
const RESOLVE_MS = 60000, DEADLINE_AFTER_MS = 900000, EXPIRY = 1000;
const MARKET = testAttestedGame({ name: 'btc-late-proof-7117', outcomes: ['Up', 'Down'], marketTerms: { nodeFeeBps: 50, donationBps: 50, question: 'Is BTC/USD up?',
  resolveAfterCloseMs: BigInt(RESOLVE_MS), deadlineAfterResolveMs: BigInt(DEADLINE_AFTER_MS), sourceRule: 'median of three test feeds' } });
const [A0, A1, A2] = MARKET.attestors;
const PEERS = [1, 2, 3, 4, 5, 6].map((n) => ({ sk: b32(n + 40), pk: schnorr.getPublicKey(b32(n + 40)) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 10000) => { for (const stop = Date.now() + ms; !ok(); await sleep(25)) assert.ok(Date.now() < stop, `timed out: ${what}`); };

let seat, dir, tip, asks, answers, servers, settles, posts;
const start = async () => {
  seat = await serve(openStore(join(dir, 'seat.db')), { port: 0, plugins: [MARKET.registration], roundClock: testNow, chainTip: async () => tip });
  seat.dkg.peers = servers.map((s) => `http://127.0.0.1:${s.address().port}`);
  const settle = seat.settlements.settle.bind(seat.settlements);
  settles = new Map();
  seat.settlements.settle = (rid) => { settles.set(toHex(rid), (settles.get(toHex(rid)) || 0) + 1); return settle(rid); };
};
const withSeat = async (fn) => {
  dir = mkdtempSync(join(tmpdir(), 'late-outcome-')); tip = EXPIRY - 100; asks = new Map(); answers = new Map(); servers = []; posts = [];
  for (const i of PEERS.keys()) {
    const s = createServer((req, res) => {
      const u = new URL(req.url, 'http://x'), rid = u.searchParams.get('round');
      if (u.pathname === '/outcome') posts.push({ peer: i, rid, word: req.headers['x-arena-outcome-held'] });
      if (u.pathname !== '/outcome-held') { res.statusCode = 404; return res.end(); }
      if (i === 0) asks.set(rid, (asks.get(rid) || 0) + 1);
      const a = answers.get(rid) && answers.get(rid)[i];
      if (!a) { res.statusCode = 404; return res.end(); }
      return res.end(JSON.stringify(a));
    });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    servers.push(s);
  }
  try { await start(); await fn(); }
  finally { await seat.close(); for (const s of servers) { s.closeAllConnections(); s.close(); } }
};

// A MARKET WHOSE DEADLINE PASSED 40 s AGO, two entries staked at this seat, no outcome taken here
let nonce = 0;
const market = ({ agoMs = 40000, state = true, expiration = EXPIRY, attested = null } = {}) => {
  nonce++;
  const c = { protocolVersion: GAME_MARKET_VERSION, networkId: b32(0x4e), configHash: b32(0), censusConfirmations: 6, gameVerifySlots: 7, settlementSlots: 7,
    gameId: MARKET.registration.gameId, simCoreHash: b32(0), startTimeMs: 0n, entryCloseMs: BigInt(testNow() - RESOLVE_MS - DEADLINE_AFTER_MS - agoMs), objectionWindowMs: 600000n,
    custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: [],
    donationSetId: b32(0xd0), censusHeight: 964900, censusRoot: b32(nonce), committeeTimeMs: 500n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n,
    bondMinSats: 100000n, blockTicks: 9000, exposureReference: 12451840, corridorHalfWidth: 3014656, spawnFreeRadius: 1441792, timeFloor: 16384,
    timeCeil: 98304, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [seat.round.pubkey, ...PEERS.map((p) => p.pk)] };
  const rid = roundId(c), m = { c, rid, hex: toHex(rid), deadlineMs: Number(c.entryCloseMs) + RESOLVE_MS + DEADLINE_AFTER_MS,
    eids: [b32(0x40 + nonce), b32(0xa0 + nonce)], outs: [`${toHex(b32(0x40 + nonce))}:0`, `${toHex(b32(0xa0 + nonce))}:0`] };
  if (attested) attested(m);
  const { db } = seat.round;
  db.exec('BEGIN');
  db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms) VALUES (?, ?, 0, ?)').run(rid, encodeRoundContract(c), 1);
  m.eids.forEach((e, i) => db.prepare('INSERT INTO stake_locks (entry_id, round_id, outpoint, fields, contract_id, verified_ms) VALUES (?, ?, ?, ?, ?, 1)').run(e, rid, m.outs[i], JSON.stringify({ expiration }), `c${nonce}${i}`));
  if (state) db.prepare("INSERT INTO market_states (round_id, state, reason, why, at_ms) VALUES (?, 'VOID', ?, 'x', ?)").run(rid, state === true ? 'deadline' : state, m.deadlineMs);
  db.exec('COMMIT');
  return m;
};
const attestation = (m, outcome = 0, by = [A0, A1]) => {
  const body = { roundId: m.rid, outcome, observedAtMs: m.c.entryCloseMs + BigInt(RESOLVE_MS) };
  return { body: attestationBodyId(body), raw: encodeAttestation({ ...body, signatures: by.map((a) => attestorSign(a, body)) }), observedAtMs: body.observedAtMs, outcome };
};
/** Peer `p`'s answer: its word on `att` of market `m`; `x` changes what is signed or said. */
const word = (p, m, att = attestation(m), x = {}) => {
  const said = { takenMs: m.deadlineMs - 500000, deadlineMs: m.deadlineMs, roundId: m.rid, bodyId: att.body, key: p.pk, sk: p.sk, against: [], ...x };
  return { round: m.hex, deadlineMs: String(said.deadlineMs), against: said.against, held: { attestation: toHex(att.raw), takenMs: said.takenMs, key: toHex(said.key),
    sig: toHex(schnorr.sign(outcomeHeldId({ roundId: said.roundId, bodyId: said.bodyId, takenMs: BigInt(said.takenMs), deadlineMs: BigInt(said.deadlineMs) }), said.sk)) } };
};
const three = (m) => PEERS.map((p, i) => (i < 3 ? word(p, m) : null));
const stateOf = (m) => (seat.round.marketState(m.rid) || {}).state || null;
const taken = async (m, given) => { answers.set(m.hex, given); await until(`market ${m.hex.slice(0, 8)} is taken`, () => ['ATTESTED', 'FINAL'].includes(stateOf(m))); };
// `unasked`: this seat never asks for it, so there is no ask to wait for
const notTaken = async (cases) => {
  for (const [, m, given] of cases) answers.set(m.hex, given);
  const at = cases.map(([, m]) => asks.get(m.hex) || 0);
  for (const [i, [what, m, , unasked]] of cases.entries()) if (!unasked) await until(`${what}: asked with its answers in place`, () => (asks.get(m.hex) || 0) > at[i], 20000);
  await sleep(1200);
  assert.deepEqual(cases.filter(([, m]) => ['ATTESTED', 'FINAL'].includes(stateOf(m))).map(([what]) => what), [], 'an outcome was taken');
};

test('#7117 three seats\' signed words take a stored VOID and a market never read here, at the third earliest of their times', () => withSeat(async () => {
  const stored = market(), unread = market({ state: null });
  const times = [500000, 400000, 300000, 200000];
  await taken(stored, PEERS.map((p, i) => (i < 4 ? word(p, stored, undefined, { takenMs: stored.deadlineMs - times[i] }) : null)));
  await taken(unread, three(unread));
  // one lying seat stops nothing: an attestation of the other outcome that does not stand, and answers that are no answers
  const lied = market(), forged = toHex(attestation(lied, 1, [A2]).raw);
  await taken(lied, [...three(lied).slice(0, 3), { round: lied.hex, held: null, against: [forged, 'zz', 7] }, { held: { attestation: 5, takenMs: 'x' }, against: 'no' }, []]);
  const s = seat.round.marketState(stored.rid), row = seat.round.outcomeAttestations(stored.rid)[0];
  assert.deepEqual([s.outcome, s.firstMs, Number(row.received_ms)], [0, stored.deadlineMs - 300000, stored.deadlineMs - 300000]);
  assert.ok(Number(row.taken_ms) >= stored.deadlineMs, 'the late taker did not keep its own later time');
  const own = await (await fetch(`http://127.0.0.1:${seat.port}/outcome-held?round=${stored.hex}`)).json();
  assert.equal(own.held, null, 'a seat that took the outcome late gave its word that it held it in time');
  await until('the market is settled', () => (settles.get(stored.hex) || 0) >= 1);
}));

test('#7117 what is no proof takes nothing', () => withSeat(async () => {
  const m = Array.from({ length: 12 }, () => market()), other = market();
  const [P0, P1, P2, P3] = PEERS;
  await notTaken([
    ['two words', m[0], [word(P0, m[0]), word(P1, m[0])]],
    ['one key at three addresses', m[1], [word(P0, m[1]), word(P0, m[1]), word(P0, m[1], undefined, { takenMs: m[1].deadlineMs - 7 })]],
    ['a word signed for another round', m[2], [word(P0, m[2]), word(P1, m[2]), word(P2, m[2], undefined, { roundId: other.rid })]],
    ['a word signed for another body', m[3], [word(P0, m[3]), word(P1, m[3]), word(P2, m[3], undefined, { bodyId: attestation(m[3], 1).body })]],
    ['a word signed for another deadline', m[4], [word(P0, m[4]), word(P1, m[4]), word(P2, m[4], undefined, { deadlineMs: m[4].deadlineMs + 1 })]],
    ['a forged signature', m[5], [word(P0, m[5]), word(P1, m[5]), word(P2, m[5], undefined, { sk: P3.sk })]],
    ['a key that is no seat of the round', m[6], [word(P0, m[6]), word(P1, m[6]), word(P2, m[6], undefined, { sk: b32(99), key: schnorr.getPublicKey(b32(99)) })]],
    ['this seat\'s own word', m[7], [word(P0, m[7]), word(P1, m[7]), word(P2, m[7], undefined, { sk: seat.round.identity.secret, key: seat.round.pubkey })]],
    ['a word that it was taken at the deadline', m[8], [word(P0, m[8]), word(P1, m[8]), word(P2, m[8], undefined, { takenMs: m[8].deadlineMs })]],
    ['an attestation one attestor signed', m[9], PEERS.map((p) => word(p, m[9], attestation(m[9], 0, [A0])))],
    ['a standing attestation of the other outcome at one seat', m[10], [...three(m[10]).slice(0, 3), { round: m[10].hex, held: null, against: [toHex(attestation(m[10], 1, [A1, A2]).raw)] }]],
    ['words on two outcomes', m[11], [...three(m[11]).slice(0, 3), word(P3, m[11], attestation(m[11], 1, [A1, A2]))]],
  ]);
}));

test('#7117 a VOID by dispute or by a game stays; so does one whose first lock is 6 blocks from its expiry, or where the height is not known', () => withSeat(async () => {
  const dispute = market({ state: 'dispute' }), game = market({ state: 'game' }), near = market({ expiration: tip + 6 }), room = market({ expiration: tip + 7 });
  await notTaken([['dispute', dispute, three(dispute), true], ['game', game, three(game), true], ['6 blocks', near, three(near), true]]);
  await taken(room, three(room));
  tip = NaN;
  const blind = market();
  await notTaken([['height unknown', blind, three(blind), true]]);
  // THE STORE'S OWN GUARD: without an attestation from before the deadline, and out of any other terminal state, no write passes
  const to = (m) => () => seat.round.db.prepare("UPDATE market_states SET state = 'FINAL', reason = NULL WHERE round_id = ?").run(m.rid);
  for (const m of [blind, dispute, game]) assert.throws(to(m), /a terminal market state is never changed/);
}));

test('#7117 a seat that signed a refund of the market takes nothing; a cancelled order\'s return is no refund of it, before the close or after the deadline', () => withSeat(async () => {
  const fate = (m, i, ms) => seat.round.db.prepare("INSERT INTO lock_fates (outpoint, round_id, state, why, made_ms) VALUES (?, ?, 'RETURNING', 'a forfeit share given', ?)").run(m.outs[i], m.rid, ms);
  const cancel = (m, i) => seat.round.db.prepare('INSERT INTO market_cancels (entry_id, round_id, signature, received_ms) VALUES (?, ?, ?, 1)').run(m.eids[i], m.rid, new Uint8Array(64));
  // written in the same turn as the market, before any pass reads it
  const refunded = market(); fate(refunded, 0, refunded.deadlineMs + 31000);
  const both = market(); cancel(both, 0); fate(both, 0, both.deadlineMs - 1000000); fate(both, 1, both.deadlineMs + 31000);
  // the refunded lock is named by a cancelled entry of another round too: that says nothing about this one
  const elsewhere = market();
  seat.round.db.prepare('UPDATE stake_locks SET outpoint = ? WHERE entry_id = ?').run(refunded.outs[0], elsewhere.eids[0]); cancel(elsewhere, 0);
  const before = market(); cancel(before, 0); fate(before, 0, Number(before.c.entryCloseMs) - 5000);
  // a lock given back before the deadline was no refund of a VOID market, whatever it was given back for
  const early = market(); fate(early, 0, early.deadlineMs - 1);
  const after = market(); cancel(after, 0); fate(after, 0, after.deadlineMs + 31000);
  // an order cancelled after a fill: its locks came back whole only because the market was VOID
  const order = market(), standing = seat.orderBook.standing.bind(seat.orderBook);
  seat.orderBook.standing = (rid, eid) => (toHex(eid) === toHex(order.eids[0]) ? { book: true, filled: true, cancelled: true, inPending: false } : standing(rid, eid));
  cancel(order, 0); fate(order, 0, order.deadlineMs + 31000);
  await notTaken([['a refund share signed', refunded, three(refunded), true], ['a refund beside a cancelled order', both, three(both), true], ['a filled order\'s refund', order, three(order), true]]);
  await taken(before, three(before));
  await taken(after, three(after));
  await taken(early, three(early));
}));

test('#7117 a market the sweep had let go as VOID is settled once taken, also after a restart between the two', () => withSeat(async () => {
  // the attestation came after the deadline and was kept as evidence: the sweep asked the round, read VOID and let it go
  const evidence = (m) => { const a = attestation(m); seat.round.putOutcomeAttestation({ bodyId: a.body, roundId: m.rid, outcome: 0, observedAtMs: a.observedAtMs, bytes: a.raw, receivedMs: m.deadlineMs + 35000 }); };
  const m = market({ attested: evidence }), kept = market();
  await until('the sweep asks the VOID round', () => (settles.get(m.hex) || 0) >= 1);
  await sleep(1500);
  const asked = settles.get(m.hex);
  await sleep(500);
  assert.equal(settles.get(m.hex), asked, 'the VOID round did not leave the sweep');
  await taken(m, three(m));
  await until('the taken round is settled', () => settles.get(m.hex) > asked);
  // RESTART BETWEEN THE TAKING AND THE SETTLEMENT
  await taken(kept, three(kept));
  await seat.close();
  answers.clear();
  await start();
  await until('the restarted seat settles it', () => (settles.get(kept.hex) || 0) >= 1);
  assert.ok(['ATTESTED', 'FINAL'].includes(stateOf(kept)));
}));

test('#7117 a store made by the tree before: its VOID is taken, and a seat\'s word on its rows is only what their time proves', () => withSeat(async () => {
  const m = market();
  await seat.close();
  const old = openStore(join(dir, 'seat.db'));   // the older tree's column list and trigger
  old.exec(`DROP TRIGGER market_states_terminal_update; ALTER TABLE outcome_attestations DROP COLUMN taken_ms;
    CREATE TRIGGER market_states_terminal_update BEFORE UPDATE ON market_states WHEN OLD.state IN ('FINAL', 'VOID') BEGIN SELECT RAISE(ABORT, 'a terminal market state is never changed'); END;`);
  assert.throws(() => old.prepare("UPDATE market_states SET state = 'FINAL' WHERE round_id = ?").run(m.rid), /never changed/);
  old.close();
  await start();
  await taken(m, three(m));
  const D = 1_000_000_000;
  assert.deepEqual([[D - DEADLINE_VOID_GRACE_MS - 1, null], [D - DEADLINE_VOID_GRACE_MS, null], [D - 5, null], [D - 5, D - 4], [D - 50000, D + 9]]
    .map(([received_ms, taken_ms]) => ownIntakeMs({ received_ms, taken_ms }, D)), [D - DEADLINE_VOID_GRACE_MS - 1, null, null, D - 4, D + 9]);
}));

test('#7117 a seat gives its word on what it took in time itself, not on an outcome handed on to it across the deadline', () => withSeat(async () => {
  const put = (m, receivedMs, takenMs) => { const a = attestation(m); seat.round.putOutcomeAttestation({ bodyId: a.body, roundId: m.rid, outcome: 0, observedAtMs: a.observedAtMs, bytes: a.raw, receivedMs, takenMs }); };
  const own = market({ state: null }), handed = market({ state: null });
  put(own, own.deadlineMs - 700000, own.deadlineMs - 700000); put(handed, handed.deadlineMs - 5, handed.deadlineMs + 8000);
  const ask = async (m) => (await (await fetch(`http://127.0.0.1:${seat.port}/outcome-held?round=${m.hex}`)).json());
  const said = await ask(own), a = attestation(own);
  assert.equal(said.held.takenMs, own.deadlineMs - 700000);
  assert.ok(schnorr.verify(Buffer.from(said.held.sig, 'hex'), outcomeHeldId({ roundId: own.rid, bodyId: a.body, takenMs: BigInt(said.held.takenMs), deadlineMs: BigInt(own.deadlineMs) }), seat.round.pubkey));
  assert.equal(said.held.key, toHex(seat.round.pubkey));
  assert.equal((await ask(handed)).held, null, 'a word was given on a time another seat proved');
  assert.equal((await fetch(`http://127.0.0.1:${seat.port}/outcome-held?round=${toHex(b32(9))}`)).status, 404);
}));

test('#6118 a seat\'s signed word goes with the first post of the outcome it took; a peer\'s is kept once a key, only signed by a seat of the round and dated before the deadline', () => withSeat(async () => {
  const m = market({ state: null, agoMs: -500000 }), other = market({ state: null, agoMs: -500000 }), a = attestation(m), [P0, P1, P2] = PEERS;
  const post = async (w) => { const r = await fetch(`http://127.0.0.1:${seat.port}/outcome?round=${m.hex}`, { method: 'POST', body: a.raw, headers: { 'x-arena-relayed': '1', ...(w === null ? {} : { 'x-arena-outcome-held': typeof w === 'string' ? w : JSON.stringify(w) }) } });
    assert.ok(r.status === 200 || r.status === 201, `${r.status} ${await r.text()}`); };
  const said = (p, x) => { const { key, takenMs, sig } = word(p, m, a, { takenMs: testNow() - 5, ...x }).held; return { key, takenMs, sig }; };
  const kept = () => JSON.parse(seat.round.outcomeAttestations(m.rid)[0].words || '[]');
  await post(null);
  // ITS OWN WORD, once to each peer (they answer 404 and are not posted to again), and it is this seat's over this body
  await until('the outcome is handed on', () => posts.filter((p) => p.rid === m.hex).length === PEERS.length);
  for (const p of posts) { assert.ok(p.word, 'handed on without this seat\'s word'); const w = JSON.parse(p.word); assert.equal(w.key, toHex(seat.round.pubkey)); assert.ok(w.takenMs < m.deadlineMs);
    assert.ok(schnorr.verify(Buffer.from(w.sig, 'hex'), outcomeHeldId({ roundId: m.rid, bodyId: a.body, takenMs: BigInt(w.takenMs), deadlineMs: BigInt(m.deadlineMs) }), seat.round.pubkey)); }
  const outside = { sk: b32(99), pk: schnorr.getPublicKey(b32(99)) };
  for (const w of [said(P0, { takenMs: m.deadlineMs }), said(P0, { takenMs: m.deadlineMs + 5 }), said(P0, { sk: P1.sk }), said(outside), said(P0, { roundId: other.rid }), said(P0, { bodyId: attestation(m, 1).body }),
    said(P0, { deadlineMs: m.deadlineMs + 1 }), said(P0, { key: seat.round.pubkey }), 'x', 'null', '[]', '{"key":5}', JSON.stringify({ ...said(P0), more: 'x'.repeat(600) })]) await post(w);
  assert.deepEqual(kept(), [], 'a word that proves nothing was kept');
  const first = said(P0);
  await post(first); await post(said(P0, { takenMs: first.takenMs - 1000 }));
  assert.deepEqual(kept(), [first], 'more than one word of a key');
  for (let i = 0; i < 3; i++) for (const p of [...PEERS, outside]) await post(said(p, { takenMs: testNow() - 10 - i }));
  assert.deepEqual(kept().map((w) => w.key).sort(), PEERS.map((p) => toHex(p.pk)).sort(), 'the bound is one word a settlement seat');
  assert.equal(posts.filter((p) => p.rid === m.hex).length, PEERS.length, 'a peer was posted to again');
}));

test('#6118 a word another seat kept counts, also when its signer denies it later; of two words the denier is not counted among those that can give none', () => withSeat(async () => {
  const none = (p, m) => { const saidMs = m.deadlineMs + 50; return { round: m.hex, deadlineMs: String(m.deadlineMs), held: null, against: [], none: { saidMs, key: toHex(p.pk),
    sig: toHex(schnorr.sign(outcomeNotHeldId({ roundId: m.rid, deadlineMs: BigInt(m.deadlineMs), saidMs: BigInt(saidMs) }), p.sk)) } }; };
  const carries = (p, m, others) => { const o = word(p, m); return { ...o, carried: { attestation: o.held.attestation, words: others.map((q) => { const { key, takenMs, sig } = word(q, m).held; return { key, takenMs, sig }; }) } }; };
  const [P0, P1, P2, P3, P4] = PEERS, yes = market(), no = market();
  await notTaken([['two words, one of them denied', no, [carries(P0, no, [P1]), none(P1, no), none(P2, no), none(P3, no), none(P4, no), null]]]);
  // seat 6 has not answered: with its word there would be three, so this seat signs no refund yet
  assert.match(seat.round.marketState(no.rid).state, /VOID/);
  const given = answers.get(no.hex), seats = [seat.round.pubkey, ...PEERS.map((p) => p.pk)], q = { roundId: no.rid, deadlineMs: no.deadlineMs, seats, own: seat.round.pubkey };
  assert.deepEqual([saidNotHeld(given, q), saidNotHeld(given, { ...q, gave: [toHex(P0.pk), toHex(P1.pk)] })], [4, 3]);
  await taken(yes, [carries(P0, yes, [P1, P2]), none(P1, yes), none(P2, yes), null, null, null]);
}));

test('#7765 a dishonest seat whose words cannot be read keeps the winner\'s outcome from nobody', () => withSeat(async () => {
  const key = { toString: 1 };
  for (const bad of [(h) => ({ ...h, key }), (h, m) => ({ ...word(PEERS[0], m).held, takenMs: key }), (h) => ({ ...h, sig: key })]) {
    const m = market(), o = word(PEERS[3], m), h = bad(o.held, m);
    await taken(m, [...three(m).slice(0, 3), { ...o, held: h, carried: { attestation: o.held.attestation, words: [h] }, none: { key, saidMs: m.deadlineMs + 5, sig: key } }, null, null]);
  }
}));
