// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ONE CASE OF timer-fails*.test.js IN A PROCESS OF ITS OWN (kanban #6881): `node timer-fails-child.js "<place>, once|for ever"`. What the seat
// leaves unhandled ends this process, as it ends a seat's. The last line is `RESULT {json}`.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr } from '@noble/curves/secp256k1.js';

import { openStore, adoptIdentity, OPEN, CLOSED } from '../src/store.js';
import { serve } from '../src/server.js';
import { Round } from '../src/round.js';
import { Verifier } from '../src/verify.js';
import { LockSettlement } from '../src/settlement.js';
import { encodeRoundContract, roundId, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { SEATING_LEAD_MS } from '../../arena-protocol/src/seating.js';
import { STAKE_NOT_SEEN } from '../../arena-protocol/src/constants.js';
import { seriesId, seriesRound, GRID_SERIES_LEAD_MIN_MS } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../src/series-line.js';
import { b32, contractFor, wait, say } from './window-fixture.js';
import { signerNodes as twoSeats, joinAndBuild } from './first-mark-fixture.js';
import { lockPort } from './lock-fixture.js';
import { HOSTED } from './plugins/hosted.js';

const LOCKED = 'database is locked';
const errors = [], lines = [];
const { error, log } = console;
console.error = (...a) => { errors.push(a.join(' ')); error(...a); };
console.log = (...a) => { lines.push(a.join(' ')); log(...a); };
// three timers without a knob: the assigning of posted rounds (5 s), the return to the census (30 s), a first mark's re-offer (2.5 s)
const { setInterval: realInterval, setTimeout: realTimeout } = globalThis;
let inReoffer = false;
const reofferWaits = [];
globalThis.setInterval = (fn, ms, ...rest) => realInterval(fn, ms === 5000 || ms === 30000 ? 100 : ms, ...rest);
globalThis.setTimeout = (fn, ms, ...rest) => {
  if (!new Error().stack.includes('at reofferSoon ')) return realTimeout(fn, ms, ...rest);
  reofferWaits.push(ms);
  return realTimeout(() => { inReoffer = true; try { fn(); } finally { inReoffer = false; } }, 100);
};
const until = async (ok, ms = 60000) => { for (const stop = performance.now() + ms; performance.now() < stop; await wait(20)) if (ok()) return true; return ok(); };
const said = (text) => lines.filter((l) => l.includes(text)).length;

const secret = schnorr.utils.randomSecretKey();
const self = schnorr.getPublicKey(secret), other = schnorr.getPublicKey(schnorr.utils.randomSecretKey());
const [names, often] = process.argv[2].split(', ');
const times = often === 'once' ? 1 : Infinity;

/** A read of the store that throws `times` times where `when(...args)`, then answers as before, or as `then(...args)` says. */
function breaks(object, method, { when = () => true, then = null, fault = { threw: 0 } } = {}) {
  const real = object[method];
  object[method] = function (...args) {
    if (!when(...args)) return real.apply(this, args);
    if (fault.threw < times) { fault.threw++; throw new Error(LOCKED); }
    return then ? then(...args) : real.apply(this, args);
  };
  return fault;
}
/** The same for the statements of a store that begin with `sql`. */
function breaksQuery(db, sql, method, when) {
  const { prepare } = db, fault = { threw: 0 };
  db.prepare = function (text) {
    const q = prepare.call(this, text);
    if (text.startsWith(sql)) breaks(q, method, { when, fault });
    return q;
  };
  return fault;
}
/** Two rounds, the first the one whose read fails, with an entry each when `entered`. */
function rounds(db, { state = OPEN, entered = false, assigned = true, openedMs = 1000, many = 2, ...over } = {}) {
  return Array.from({ length: many }, (_, i) => i + 1).map((n) => {
    const contract = { ...contractFor([self, other], 3000n), stakeMsat: 0n, ...over, censusRoot: b32(n) };
    const rid = roundId(contract), key = toHex(rid);
    db.prepare('INSERT INTO rounds (round_id, contract, state, opened_ms, closed_ms) VALUES (?, ?, ?, ?, ?)').run(rid, encodeRoundContract(contract), state, openedMs + n, state === CLOSED ? 5000 : null);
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
  const url = `http://127.0.0.1:${server.address().port}`, real = globalThis.fetch;
  let out = 0;
  globalThis.fetch = (at, ...more) => { const r = real(at, ...more); if (String(at).startsWith(url)) { out++; const back = () => { out--; }; r.then(back, back); } return r; };
  // `row` for a pass only when no ask to this seat is out: a real pass comes 60 s or more after the last, an ask waits 15 s at most (kanban #8422)
  return { asked, url, betweenAsks: (row) => (out ? [] : [row]), servedFileGiven: { peers: () => [{ base: url, node: 'ab'.repeat(32) }] } };
}

/** The start's walk while its list does not read, until a round that is over (b) was closed here and its close logic ran once - and threw, when `threw`. */
async function closedMeanwhile(threw) {
  const db = store(), [a, b] = rounds(db, { state: CLOSED, entered: true }), closes = closesOf(), { settleRound } = Verifier.prototype, { eachClosedRound } = Round.prototype;
  db.prepare('UPDATE rounds SET state = ?, closed_ms = NULL WHERE round_id = ?').run(OPEN, b.rid);
  Verifier.prototype.settleRound = async (rid) => { const got = await settleRound(rid); if (threw && b.is(rid) && closes(b) === 1) throw new Error(LOCKED); return got; };
  const fault = { threw: 0 };
  Round.prototype.eachClosedRound = function (...args) { if (closes(b)) return eachClosedRound.apply(this, args); fault.threw = 1; throw new Error(LOCKED); };
  // `everyMs`: a close that threw is run again by the walk, not before it by its own retry
  const d = await seat(db, { closeAtEnd: { everyMs: 100 }, finality: { everyMs: 60000, maxEveryMs: 100 } });
  const again = (r) => said(`[close] ${r.key.slice(0, 16)} closed with`);
  return { d, fault, done: () => again(a), others: () => (closes(b) > (threw ? 1 : 0) ? closes(b) : 0), marked: () => again(b) };
}

// Each place: { d, fault, done, others }: the seat, the read that fails, how often the interrupted work was done, and the work beside it. The close
// sweep's rounds come once the seat stands: a round it holds before is taken by the start's own first pass, not by the timer.
const PLACES = {
  'close sweep': async () => {
    const db = store(), closes = closesOf();
    const d = await seat(db, { closeAtEnd: { everyMs: 100 }, finality: { everyMs: 100, closeTurnMs: 200 } });
    const [a, b] = rounds(db), fault = breaks(d.round, 'close', { when: a.is });
    return { d, fault, done: () => closes(a), others: () => closes(b) };
  },
  'close sweep the entries of a round': async () => {
    let a = null;
    const db = store(), closes = closesOf();
    const fault = breaksQuery(db, 'SELECT 1 FROM entries WHERE round_id = ? LIMIT 1', 'get', (rid) => !!a?.is(rid));
    const d = await seat(db, { closeAtEnd: { everyMs: 100 }, finality: { everyMs: 100, closeTurnMs: 200 } });
    const [first, b] = rounds(db);
    a = first;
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
  'late winnings': () => late('lateSettlementsWithUnpaidSends', 'sendLate', 'ACCEPTED'),
  'late settlement': () => late('lateSettlementCandidates', 'settleLate', 'SUBMITTING'),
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
  'return to the census': async () => {
    const { asked, url } = await peer();
    const db = store(), [a] = rounds(db, { openedMs: Date.now(), startTimeMs: BigInt(Date.now()) + SEATING_LEAD_MS + 30000n, entryCloseMs: BigInt(Date.now()) + SEATING_LEAD_MS + 150000n });
    const fault = breaksQuery(db, 'INSERT OR IGNORE INTO presence_proofs', 'run');
    const d = await seat(db, { peers: [url] });
    db.prepare('INSERT INTO absent_claims (root, claim, kept_ms) VALUES (?, ?, ?)').run(toHex(d.round.contractOf(a.rid).censusRoot), JSON.stringify({ claims: [{ node: toHex(self), proofs: [] }] }), Date.now());
    return { d, fault, done: () => asked.filter((u) => u === '/presence').length };
  },
  'first-mark re-offer': async () => {
    const w = await twoSeats();
    const run = await joinAndBuild(w), door = `http://127.0.0.1:${w.b.port}/first-mark`, { fetch } = globalThis;
    let offers = 0;
    globalThis.fetch = (url, o) => (String(url) !== door ? fetch(url, o)
      : Promise.resolve(++offers === 1 ? Response.json({ why: `${STAKE_NOT_SEEN}a test` }, { status: 409 }) : Response.json({ receipt: '00' })));   // kanban #7169: only a receipt or a 409 ends the asking
    const fault = breaks(w.a.round, 'get', { when: () => inReoffer });
    for (const m of run.messages.slice(0, 2)) await say(w.a.port, m);
    return { d: w.a, fault, least: 6, done: () => Math.max(0, offers - 1), marked: () => reofferWaits.slice(0, times === 1 ? 2 : 7) };
  },
  'cancel READY': async () => {
    const { asked, url } = await peer();
    // the passes come 1, 3, 10 and 30 s after the entry close. The round's clock stands 1 ms before the next one and moves only with a pass, so
    // a slow machine meets the same passes; after the good one, or the third, it stands at 10 s and the next is 20 s away
    const close = Date.now(), before = [2999, 9999];
    let at = 999;
    const db = store(), [a] = rounds(db, { protocolVersion: 40, startTimeMs: BigInt(close) - 60000n, entryCloseMs: BigInt(close) });
    const d = await seat(db, { roundClock: () => close + at });
    const fault = breaks(d.roster, 'committeeFor', { then: () => { at = 10000; return { ok: false, why: 'a test' }; },
      when: (rid) => {
        const asked = a.is(rid) && new Error().stack.includes('at settlementPeers ');
        if (asked) at = before.shift() ?? 10000;
        return asked;
      } });
    d.round.roundPeers = () => [{ node: toHex(other), endpoint: url }];
    assert.equal((await fetch(`http://127.0.0.1:${d.port}/cancels?round=${a.key}`)).status, 200);   // a peer's ask after the close starts the passes
    return { d, fault, done: () => asked.filter((u) => u.startsWith('/cancels?')).length };
  },
  'one posting a day': async () => {
    process.env.ARENA_DUP_EVERY_MS = '100';
    const { now } = Date, from = now();
    Date.now = () => from + Math.round((now() - from) * 20);   // a series is asked for again after 15 s
    const START = BigInt(from) + 8n * 3600000n;   // more than 6 h ahead: once read, it is not asked for again for 10 min
    const t = { ...contractFor([self, other], 3000n), startDeadlineTicks: undefined, committeeTimeMs: START - GRID_SERIES_LEAD_MIN_MS, startTimeMs: START, entryCloseMs: START + 80000n, stakeMsat: 100000n,
      seriesGrid: true, seriesPeriodMs: 8000n, seriesCount: 225 };
    const key = toHex(roundId(seriesRound(t, 0))), real = Round.prototype.seriesPublicationRule;
    let read = 0;
    const d = await seat(store(), { chain: 'bitcoin-regtest', chainTip: async () => 0, chainFor: () => ({ blocks: [{ header: new Uint8Array(80), transactions: [] }], firstHeight: 0 }), gridSeriesFile: join(mkdtempSync(join(tmpdir(), 'timer-fails-')), 'grid') });
    // the roster and the door of the series ask the same: only the pass itself is meant
    const fault = breaks(d.round, 'seriesPublicationRule', { when: (c) => toHex(roundId(c)) === key && /server\.js/.test(new Error().stack.split('\n')[3]),
      then: (c) => { read++; return real.call(d.round, c); } });
    const took = await fetch(`http://127.0.0.1:${d.port}/series`, { method: 'POST', body: seriesLineOf(t, encodeRoundContract) });
    assert.equal(took.status, 200, `series ${toHex(seriesId(t))}: ${await took.text()}`);
    return { d, fault, done: () => read };
  },
  'served-file gossip': async () => {
    process.env.ARENA_SERVED_FILE_GOSSIP_MS = '100';
    const { asked, betweenAsks, servedFileGiven } = await peer();
    const d = await seat(store(), { servedFileGiven });
    const fault = breaks(d.round, 'servedFileProofs', { then: () => betweenAsks({ bytes: b32(3), nodePubkey: other, signedMs: Date.now() }) });
    return { d, fault, done: () => asked.filter((u) => u === '/served-file-proof').length };
  },
  'pocket-ticket gossip': async () => {
    process.env.ARENA_POCKET_GOSSIP_MS = '100';
    const { asked, betweenAsks, servedFileGiven } = await peer();
    const db = store(), [a] = rounds(db);
    const d = await seat(db, { servedFileGiven });
    const ticket = { id: b32(4), hoster: other, round: a.rid, player: b32(5), claimKey: b32(6), amountMsat: 1000n, expiryMs: BigInt(Date.now() + 600000), issuedMs: BigInt(Date.now()) };
    const fault = breaks(d.round, 'ownOpenPocketTickets', { then: () => betweenAsks(ticket) });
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
    let read = 0, up = false;   // the file is there once the seat stands: its start reads none
    const fault = { threw: 0 };
    const file = { length: 1, * [Symbol.iterator]() { if (fault.threw < times) { fault.threw++; throw new Error(LOCKED); } read = 1; } };
    const d = await seat(store(), { seriesReload: () => (up ? file : null), seriesEveryMs: 100 });
    up = true;
    return { d, fault, done: () => read };
  },
  'the start\'s walk': async () => {
    const db = store(), [a, b] = rounds(db, { state: CLOSED, entered: true }), closes = closesOf();
    const fault = breaks(Round.prototype, 'signerNodes', { when: a.is });
    const d = await seat(db, { finality: { maxEveryMs: 100 } });
    const marked = () => (d.round.startMark('close-resume')?.picked || []).filter((k) => k === a.key || k === b.key).length;
    return { d, fault, done: () => said(`[close] ${a.key.slice(0, 16)} closed with`), others: () => Math.min(closes(b), said(`[close] ${b.key.slice(0, 16)} closed with`)), marked };
  },
  'the start\'s walk a round closed meanwhile': () => closedMeanwhile(false),
  'the start\'s walk a close that threw meanwhile': () => closedMeanwhile(true),
  'the start\'s walk its list': async () => {
    const db = store(), [a, b] = rounds(db, { state: CLOSED, entered: true });
    closesOf();
    const fault = breaks(Round.prototype, 'eachClosedRound');
    const d = await seat(db, { finality: { maxEveryMs: 100 } });
    const pickedOf = (r) => said(`[close] ${r.key.slice(0, 16)} closed with`);
    return { d, fault, done: () => Math.max(pickedOf(a), pickedOf(b)), marked: () => (d.round.startMark('close-resume')?.picked || []).length };
  },
};
/** Two late entries in the late sweep's `list`, the first the one whose row fails; `method` of the settlement does the work, once for each. */
async function late(list, method, state) {
  const did = [], is = (n) => (_, eid) => toHex(eid) === toHex(b32(n)), of = (n) => did.filter((k) => k === toHex(b32(n))).length;
  LockSettlement.prototype[method] = async (_, eid) => { did.push(toHex(eid)); return method === 'sendLate' ? [] : { ok: true, state: 'ACCEPTED', why: 'a test' }; };
  const d = await seat(store(), { finality: { lateEveryMs: 100 } });
  d.settlements.lockAfterSettlement = () => ({ why: 'claimed already' });
  const fault = breaks(d.round, 'lateLockSettlement', { when: is(1), then: () => ({ state }) });
  const { lateLockSettlement } = d.round;
  d.round.lateLockSettlement = function (...args) { return is(2)(...args) ? { state } : lateLockSettlement.apply(this, args); };
  d.round[list] = () => [1, 2].map((n) => ({ roundId: b32(9), entryId: b32(n) })).filter((x) => !did.includes(toHex(x.entryId)));
  return { d, fault, done: () => of(1), others: () => of(2) };
}
/** 200 rounds that are over while the store is locked for two seconds: what the sweep costs meanwhile, and each closed once after it. */
async function longLock() {
  const db = store(), closes = closesOf(), { close } = Round.prototype;
  let tries = 0, locked = true;
  Round.prototype.close = function (rid) { if (!locked) return close.call(this, rid); tries++; throw new Error(LOCKED); };
  const d = await seat(db, { closeAtEnd: { everyMs: 100 }, finality: { everyMs: 100, closeTurnMs: 500 } });
  const all = rounds(db, { many: 200 });
  await until(() => tries > 0);
  await wait(2000);
  locked = false;
  await until(() => all.every((r) => closes(r) > 0));
  await wait(700);
  const result = { tries, closed: all.map(closes).filter((n) => n === 1).length, said: errors.filter((l) => l.includes(LOCKED)).length };
  await d.close();
  return result;
}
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

if (names === 'a long lock') {
  console.log(`RESULT ${JSON.stringify(await longLock())}`);
  process.exit(0);
}
const { d, fault, done, others = () => 1, marked, least = 3 } = await PLACES[names]();
await until(() => (times === 1 ? done() > 0 : fault.threw >= least) && others() > 0);
await wait(700);   // what would be done twice is done by now
const alive = (await fetch(`http://127.0.0.1:${d.port}/identity`)).status === 200;
const result = { threw: times === 1 ? fault.threw : fault.threw >= 3, done: done(), others: others(), said: errors.filter((l) => l.startsWith('[timer]') && l.includes(LOCKED)).length, alive,
  ...(marked ? { marked: marked() } : {}) };
await d.close();
const had = fault.threw;
await wait(500);
console.log(`RESULT ${JSON.stringify({ ...result, afterClose: fault.threw - had })}`);
process.exit(0);
