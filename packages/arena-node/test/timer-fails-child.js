// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CASE OF timer-fails.test.js IN A PROCESS OF ITS OWN (kanban #6881): `node timer-fails-child.js "<place>, once|for ever"`. What the seat
// leaves unhandled ends this process, as it ends a seat's. The last line is `RESULT {json}`.
import http from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore, adoptIdentity, OPEN, CLOSED } from '../src/store.js';
import { serve } from '../src/server.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { LockSettlement } from '../src/settlement.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { b32, contractFor, wait } from './window-fixture.js';
import { lockPort } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';

const LOCKED = 'database is locked';
const errors = [], lines = [];
const { error, log } = console;
console.error = (...a) => { errors.push(a.join(' ')); error(...a); };
console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
const realInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...rest) => realInterval(fn, ms === 5000 ? 100 : ms, ...rest);   // the assigning of posted rounds has no knob
const until = async (ok, ms = 20000) => { for (const stop = Date.now() + ms; Date.now() < stop; await wait(20)) if (ok()) return true; return ok(); };
const said = (text) => lines.filter((l) => l.includes(text)).length;

const secret = schnorr.utils.randomSecretKey();
const self = schnorr.getPublicKey(secret), other = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
const [names, often] = process.argv[2].split(', ');
const times = often === 'once' ? 1 : Infinity;

/** A read of the store that throws `times` times where `when(...args)`, then answers as before, or as `then(...args)` says. */
function breaks(object, method, { when = () => true, then = null } = {}) {
  const real = object[method], fault = { threw: 0 };
  object[method] = function (...args) {
    if (!when(...args)) return real.apply(this, args);
    if (fault.threw < times) { fault.threw++; throw new Error(LOCKED); }
    return then ? then(...args) : real.apply(this, args);
  };
  return fault;
}
/** Two rounds, the first the one whose read fails, with an entry each when `entered`. */
function rounds(db, { state = OPEN, entered = false, assigned = true, ...over } = {}) {
  return [1, 2].map((n) => {
    const contract = { ...contractFor([self, other], 3000n), stakeMsat: 0n, ...over, censusRoot: b32(n) };
    const rid = roundId(contract), key = toHex(rid);
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(rid, encodeRoundContract(contract), state, 1000 + n, state === CLOSED ? 5000 : null);
    if (assigned) for (const k of [self, other]) db.prepare('INSERT INTO signer_nodes (round_id, pubkey) VALUES (?, ?)').run(rid, k);
    const entry = { roundId: rid, playerPubkey: b32(5), sessionPubkey: b32(6), stakeCommitment: b32(7), stakeMsat: contract.stakeMsat, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
      worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
      stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
    const eid = entryId(entry);
    if (entered) db.prepare('INSERT INTO entries (entry_id, round_id, contract, joined_ms) VALUES (?, ?, ?, ?)').run(eid, rid, encodeEntryContract(entry), 2000);
    return { rid, eid, key, is: (id) => toHex(id) === key };
  });
}
const store = () => { const db = openStore(':memory:'); adoptIdentity(db, secret); return db; };
const seat = (db, more = {}) => serve(db, { plugins: HOSTED, port: 0, funded: () => true, ...more });
/** How often the close logic ran for a round. */
const closesOf = () => {
  const ran = [];
  Verifier.prototype.settleRound = async (rid) => { ran.push(toHex(rid)); return { replayed: [], gathered: [] }; };
  return (r) => ran.filter((k) => k === r.key).length;
};
/** A seat that answers what is told to it, and the paths it was asked. */
async function peer() {
  const asked = [];
  const server = http.createServer((req, res) => { asked.push(req.url); req.resume(); res.end('{}'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { asked, servedFileGiven: { peers: () => [{ base: `http://127.0.0.1:${server.address().port}`, node: 'ab'.repeat(32) }] } };
}

// Each place: { d, fault, done, others }: the seat, the read that fails, how often the interrupted work was done, and the work beside it.
const PLACES = {
  'close sweep': async () => {
    const db = store(), [a, b] = rounds(db), closes = closesOf();
    const fault = breaks(Round.prototype, 'close', { when: a.is });
    const d = await seat(db, { closeAtEnd: { everyMs: 100 } });
    return { d, fault, done: () => closes(a), others: () => closes(b) };
  },
  'close sweep the entries of a round': async () => {
    const db = store(), [a, b] = rounds(db), closes = closesOf();
    const { prepare } = db;
    let fault;
    db.prepare = function (sql) {
      const q = prepare.call(this, sql);
      if (sql === 'SELECT 1 FROM entries WHERE round_id = ? LIMIT 1') fault = breaks(q, 'get', { when: a.is });
      return q;
    };
    const d = await seat(db, { closeAtEnd: { everyMs: 100 } });
    return { d, fault, done: () => closes(a), others: () => closes(b) };
  },
  'door sweep': async () => {
    const db = store(), [a, b] = rounds(db, { entered: true, stakeMsat: 100000n });
    const d = await seat(db, { doorSweepMs: 100 });
    const tried = [];
    d.verifier.retryClose = async (rid) => { tried.push(toHex(rid)); return { stored: false, why: 'a test' }; };
    const fault = breaks(d.round, 'stakeSeen', { when: (eid) => toHex(eid) === toHex(a.eid), then: () => ({ seenMs: 0 }) });
    const { stakeSeen } = d.round;
    d.round.stakeSeen = function (eid) { return toHex(eid) === toHex(b.eid) ? { seenMs: 0 } : stakeSeen.call(this, eid); };
    const of = (r) => tried.filter((k) => k === r.key).length;
    return { d, fault, done: () => of(a), others: () => of(b) };
  },
  winnings: async () => {
    let sent = 0;
    LockSettlement.prototype.sendWinnings = async () => { sent++; return []; };
    const d = await seat(store(), { stakeLocks: lockPort(), winningsEveryMs: 100 });
    const fault = breaks(d.round, 'roundsWithUnpaidSends', { then: () => (sent ? [] : [b32(1)]) });
    return { d, fault, done: () => sent };
  },
  'late winnings': async () => {
    const sent = [], late = [1, 2].map((n) => ({ roundId: b32(9), entryId: b32(n) }));
    const of = (n) => sent.filter((k) => k === toHex(b32(n))).length;
    LockSettlement.prototype.sendLate = async (_, eid) => { sent.push(toHex(eid)); return []; };
    const d = await seat(store(), { finality: { lateEveryMs: 100 } });
    const fault = breaks(d.round, 'lateLockSettlement', { when: (_, eid) => toHex(eid) === toHex(b32(1)), then: () => ({ state: 'ACCEPTED' }) });
    const { lateLockSettlement } = d.round;
    d.round.lateLockSettlement = function (rid, eid) { return toHex(eid) === toHex(b32(2)) ? { state: 'ACCEPTED' } : lateLockSettlement.call(this, rid, eid); };
    d.round.lateSettlementsWithUnpaidSends = () => late.filter((x) => !sent.includes(toHex(x.entryId)));
    return { d, fault, done: () => of(1), others: () => of(2) };
  },
  'settlement recovery': async () => {
    const d = await seat(store(), { finality: { maxEveryMs: 100 } });
    await wait(500);   // the start's own recovery is over
    let recovered = 0, unsettled = 0;
    d.settlements.recover = async () => { recovered++; return []; };
    d.settlements.retryUnsettled = async () => { unsettled++; return []; };
    const fault = breaks(d.round, 'lockSettlementsIn', { then: () => (recovered ? [] : [b32(1)]) });
    return { d, fault, done: () => recovered, others: () => Math.min(1, unsettled) };
  },
  'attested sweep': async () => {
    process.env.ARENA_ATTESTED_SWEEP_MS = '100';
    const db = store(), settled = [];
    for (const n of [1, 2]) db.prepare('INSERT INTO outcome_attestations (body_id, round_id, outcome, observed_ms, bytes, received_ms) VALUES (?, ?, 1, 0, ?, 0)').run(b32(0x70 + n), b32(n), new Uint8Array(1));
    const of = (n) => settled.filter((k) => k === toHex(b32(n))).length;
    LockSettlement.prototype.settle = async (rid) => { settled.push(toHex(rid)); return { ok: true, state: 'ACCEPTED' }; };
    const fault = breaks(Round.prototype, 'settlementState', { when: (rid) => toHex(rid) === toHex(b32(1)), then: (rid) => (settled.includes(toHex(rid)) ? 'ACCEPTED' : null) });
    const { settlementState } = Round.prototype;
    Round.prototype.settlementState = function (rid) { return toHex(rid) === toHex(b32(2)) ? (of(2) ? 'ACCEPTED' : null) : settlementState.call(this, rid); };
    return { d: await seat(db), fault, done: () => of(1), others: () => of(2) };
  },
  'served-file gossip': async () => {
    process.env.ARENA_SERVED_FILE_GOSSIP_MS = '100';
    const { asked, servedFileGiven } = await peer();
    const d = await seat(store(), { servedFileGiven });
    const fault = breaks(d.round, 'servedFileProofs', { then: () => [{ bytes: b32(3), nodePubkey: other, signedMs: Date.now() }] });
    return { d, fault, done: () => asked.filter((u) => u === '/served-file-proof').length };
  },
  'pocket-ticket gossip': async () => {
    process.env.ARENA_POCKET_GOSSIP_MS = '100';
    const { asked, servedFileGiven } = await peer();
    const db = store(), [a] = rounds(db);
    const d = await seat(db, { servedFileGiven });
    const ticket = { id: b32(4), hoster: other, round: a.rid, player: b32(5), claimKey: b32(6), amountMsat: 1000n, expiryMs: BigInt(Date.now() + 600000), issuedMs: BigInt(Date.now()) };
    const fault = breaks(d.round, 'ownOpenPocketTickets', { then: () => [ticket] });
    return { d, fault, done: () => asked.filter((u) => u === '/pocket-ticket-heard').length };
  },
  'assign posted rounds': async () => {
    const { a, d, keyOf } = await postedAhead();
    return { d, fault: breaks(d.round, 'signerNodes', { when: a.is, then: () => [self, other] }), done: keyOf };
  },
  // the round is assigned already: only its key is still to be made
  'assign posted rounds the claim key': async () => {
    const { d, keyOf } = await postedAhead();
    d.round.signerNodes = () => [self, other];
    return { d, fault: breaks(d.dkg, 'epochFor'), done: keyOf };
  },
  'claim key run': async () => {
    const { d, ran, keyOf } = await postedAhead();
    d.round.signerNodes = () => [self, other];
    return { d, fault: breaks(d.dkg, 'signerNodeFor', { when: () => ran() > 0 }), done: keyOf };
  },
  'series file': async () => {
    let read = 0;
    const fault = { threw: 0 };
    const file = { length: 1, * [Symbol.iterator]() { if (fault.threw < times) { fault.threw++; throw new Error(LOCKED); } read = 1; } };
    return { d: await seat(store(), { seriesReload: () => file, seriesEveryMs: 100 }), fault, done: () => read };
  },
  'the start\'s walk': async () => {
    const db = store(), [a, b] = rounds(db, { state: CLOSED, entered: true }), closes = closesOf();
    const fault = breaks(Round.prototype, 'signerNodes', { when: a.is });
    const d = await seat(db, { finality: { maxEveryMs: 100 } });
    const marked = () => (d.round.startMark('close-resume')?.picked || []).filter((k) => k === a.key || k === b.key).length;
    return { d, fault, done: () => said(`[close] ${a.key.slice(0, 16)} closed with`), others: () => Math.min(closes(b), said(`[close] ${b.key.slice(0, 16)} closed with`)), marked };
  },
  'the start\'s walk its list': async () => {
    const db = store(), [a, b] = rounds(db, { state: CLOSED, entered: true });
    closesOf();
    const fault = breaks(Round.prototype, 'eachClosedRound');
    const d = await seat(db, { finality: { maxEveryMs: 100 } });
    const pickedOf = (r) => said(`[close] ${r.key.slice(0, 16)} closed with`);
    return { d, fault, done: () => Math.max(pickedOf(a), pickedOf(b)), marked: () => (d.round.startMark('close-resume')?.picked || []).length };
  },
};
/** A round posted ahead of its beacon, held in the store with no signer nodes; its key is held once a run was made. */
async function postedAhead() {
  const now = BigInt(Date.now());
  const db = store(), [a] = rounds(db, { assigned: false, committeeTimeMs: now + 1500n, startTimeMs: now + 60000n, entryCloseMs: now + 180000n });
  const d = await seat(db, { chainFor: () => undefined });
  let runs = 0;
  d.dkg.run = async () => { runs++; return { ok: true }; };
  d.dkg.signerNodeFor = () => ({ ok: runs > 0 });
  // two rounds wait here, and both name one committee: one key, one run
  return { a, d, ran: () => runs, keyOf: () => said('this signer node holds the round\'s key') };
}

const { d, fault, done, others = () => 1, marked } = await PLACES[names]();
await until(() => (times === 1 ? done() > 0 : fault.threw >= 3) && others() > 0);
await wait(700);   // what would be done twice is done by now
const alive = (await fetch(`http://127.0.0.1:${d.port}/identity`)).status === 200;
const result = { threw: times === 1 ? fault.threw : fault.threw >= 3, done: done(), others: others(), said: errors.filter((l) => l.startsWith('[timer]') && l.includes(LOCKED)).length, alive,
  ...(marked ? { marked: marked() } : {}) };
await d.close();
const had = fault.threw;
await wait(500);
console.log(`RESULT ${JSON.stringify({ ...result, afterClose: fault.threw - had })}`);
process.exit(0);
