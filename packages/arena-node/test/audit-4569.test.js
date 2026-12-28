// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4569 (from wf20-c0-seat-opr-2, audit, one malicious seat): the hosted Orange Pill Run client counted every /play answer of
// SIGNED_RECEIPT_BYTES as a receipt - unread, and for EVERY message sent to that seat (the batch's answer too). One seat answering the batch
// and the mark with junk of that length counted twice: 3 seats holding the run's last mark were shown as "held by 5 of the round's 7 nodes"
// (5 needed). SAFE: only the mark's answer counts, as a receipt of that mark (checkpointId) signed by a node key the handoff names for the
// seat that answered, and a node counts once per mark. Real receipts of real seats still count (5 honest seats: held by 5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { SIGNED_RECEIPT_BYTES, encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { splitSigned, decodeCheckpoint, checkpointId, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';
import { pageTimers } from './page-timers.js';

const OPR_SCRIPT = 'tools/hosted-games/opr.js';   // the built game script
const ROOT = new URL('../../../', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));
const DAY0 = 1796083200000n;
function dayContract(startMs = DAY0, blockTicks = 10800) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: b32(0x6a), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

const SEATS = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
// each seat's node key (BIP-340), as the handoff's committee names it; and one stranger's
const KEY = new Map(SEATS.map((s, i) => [s.slice(7), schnorr.utils.randomSecretKey()]));
const STRANGER = schnorr.utils.randomSecretKey();
const nodeOf = (sk) => schnorr.getPublicKey(sk);
/** A real signed receipt of mark `id` by the node of secret key `sk`. */
function receipt(id, sk) {
  const r = { checkpointId: id, receivedAtMs: BigInt(Date.now()), nodePubkey: nodeOf(sk) };
  return joinSignedReceipt(encodeCheckpointReceipt(r), schnorr.sign(receiptId(r), sk));
}
const isMark = (b) => { if (b.length !== SIGNED_CHECKPOINT_BYTES) return null; try { return checkpointId(decodeCheckpoint(splitSigned(b).body)); } catch { return null; } };

/** One page load of the built hosted script, its timers stopped when test `t` ends; `answer(seat, bytes, markId)` is each seat's /play answer. -> { result, run, sent, stopped } */
async function play(t, answer) {
  const contract = dayContract(DAY0, 60), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const board = { day: { start: '2026-12-01T00:00:00.000Z', end: '2099-12-02T00:00:00.000Z', attempts: 5, runTicks: 60 }, level: { seed, levelHash: 'ab', candles: cents },
    runs: [{ entryId: eid, outcome: 'CRASHED', score: 0 }], boards: { players: [], automated: [] } };
  const steps = [];
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: { classList: { add() {}, remove() {} } } };
  const lib = req(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(eid), batches: [], marks: [] }));   // a seat that holds nothing of the run yet (kanban #6084)
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(e));
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(board));
    return new Response('no', { status: 404 }); };
  class FakeWS { constructor(u) { this.u = u; setTimeout(() => this.onopen && this.onopen(), 1); }
    send(b) { const seat = this.u.slice(5, 7), reply = answer(seat, b, isMark(b));
      setTimeout(() => this.onmessage && this.onmessage({ data: reply instanceof Uint8Array ? reply.slice().buffer : reply }), 1); } close() {} }
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    ...pageTimers(t), console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date, JSON, BigInt,
    WebSocket: FakeWS, crypto: { subtle: { sign: async (_a, _k, bytes) => ed25519.sign(bytes, session) } },
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage: null,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(),
      handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: SEATS.map((s) => ({ node: toHex(nodeOf(KEY.get(s.slice(7)))), endpoint: s.replace('http', 'ws') })) },
      // hosted.js's own verify (the curve's BIP-340 check)
      verify: (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } },
      seats: SEATS, round: { ...contract, startTimeMs: BigInt(Date.now() - 3000), gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {},
      step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  const O = () => W.ARENA_OPR_HOSTED;
  for (let i = 0; i < 200 && !(O().stopped || (O().result && O().result.receipts != null)); i++) await new Promise((r) => setTimeout(r, 50));
  return { stopped: O().stopped, result: O().result, run: O().run, sent: steps.filter(([s]) => s === 'sent').map(([, x]) => x) };
}

const honest = (seat, b, id) => (id ? receipt(id, KEY.get(seat)) : '0');
const down = () => 'refused: not seated';
// s1's batch answer: a real receipt of some mark (it has not seen this one yet)
const s1last = new Uint8Array(32).fill(3);

test('kanban #4569: one seat answering the batch and the mark with junk of a receipt\'s length is no receipt (card case)', async (t) => {
  const p = await play(t, (seat, b, id) => (seat === 's1' ? new Uint8Array(SIGNED_RECEIPT_BYTES).fill(0xee)
    : ['s2', 's3', 's4'].includes(seat) ? honest(seat, b, id) : down()));
  assert.equal(p.stopped, undefined, `stopped: ${p.stopped}`);
  console.log('3 seats hold the mark | counted:', p.result.receipts, '| needed:', p.run.needed, '|', JSON.stringify(p.sent));
  assert.equal(p.result.receipts, 3, 'only the three seats that hold the mark are counted');
  assert.ok(p.result.receipts < p.run.needed, 'the page does not say the run is held');
});

test('kanban #4569: a seat counts once, only for its own receipt of this mark', async (t) => {
  let s2copy = null;
  const p = await play(t, (seat, b, id) => {
    const m = id || null;
    if (seat === 's1') return receipt(m || s1last, KEY.get('s1'));                       // its real receipt, as the batch's answer AND the mark's
    if (seat === 's5') return m ? receipt(m, STRANGER) : '0';                            // a receipt by a key not on the committee
    if (seat === 's6') return m ? (s2copy || receipt(m, KEY.get('s2'))) : '0';           // s2's real receipt, replayed by another seat
    if (seat === 's7') return m ? receipt(new Uint8Array(32).fill(9), KEY.get('s7')) : '0';   // its own key, another mark
    if (seat === 's2' && m) { s2copy = receipt(m, KEY.get('s2')); return s2copy; }
    return honest(seat, b, id);
  });
  assert.equal(p.stopped, undefined, `stopped: ${p.stopped}`);
  console.log('s1..s4 hold the mark | counted:', p.result.receipts, '| needed:', p.run.needed, '|', JSON.stringify(p.sent));
  assert.equal(p.result.receipts, 4, 's1, s2, s3, s4 once each; the stranger, the replay and the other mark not at all');
  assert.ok(p.result.receipts < p.run.needed);
});

test('kanban #4569: five honest seats\' real receipts hold the run', async (t) => {
  const p = await play(t, (seat, b, id) => (['s1', 's2', 's3', 's4', 's5'].includes(seat) ? honest(seat, b, id) : down()));
  assert.equal(p.stopped, undefined, `stopped: ${p.stopped}`);
  assert.equal(p.result.receipts, 5);
  assert.ok(p.result.receipts >= p.run.needed);
});
