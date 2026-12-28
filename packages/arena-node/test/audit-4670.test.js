// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c1-seat-opr #1 (audit, one malicious seat): the hosted Orange Pill Run client reads the player's entry with entryAt(), which asks the
// seats in rank order and takes the FIRST decodable answer; only a fetch error, a non-200 or an undecodable body falls through to the next
// seat. entryRefusal() then refuses the run when that one entry is not the handed-over one. One seat of rank 0 that answers GET /entry?id=<x>
// with ANY decodable entry contract (another player's public entry of the round, or one of its own making) stops every player's run:
// "Not played: the entry the nodes hold is not the one handed over" - though six honest seats hold the right entry. SAFE: an answer that is
// not the handed-over entry is skipped and the next seat asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
const OPR_SCRIPT = 'tools/hosted-games/opr.js';   // the built game script (opr-build.mjs not imported: it loads the other games' trees)
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';
import { pageTimers } from './page-timers.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));
const DAY0 = 1796083200000n;
// the day round contract of arena-protocol/test/day-round-3990.test.js dayContract (inlined: that file loads tools/manifest-v40.mjs, which needs
// every app placed in the tree); its game id a stand-in - the hosted script never reads it
function dayContract(startMs = DAY0) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: b32(0x6a), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

test('audit-4670: one seat\'s wrong GET /entry answer does not stop an honest player\'s run', async (t) => {
  const contract = dayContract(), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const level = { seed, levelHash: 'ab', candles: cents };
  const runs = [{ entryId: eid, outcome: 'CRASHED', score: 0 }];
  const honest = { day: { start: '2026-12-01T00:00:00.000Z', end: '2099-12-02T00:00:00.000Z', attempts: 5, runTicks: 10800 }, level, runs, boards: { players: [], automated: [] } };
  // THE ATTACKER: seat of rank 0 answers GET /entry with another (decodable) entry of the same round - e.g. another player's public entry
  const other = { ...e, playerPubkey: b32(0x52), attempt: 1 };
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const steps = [];
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: { classList: { add() {}, remove() {} } } };
  const lib = req(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(eid), batches: [], marks: [] }));   // a seat that holds nothing of the run yet (kanban #6084)
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(s.startsWith('http://s1/') ? other : e));
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(honest));
    return new Response('no', { status: 404 }); };
  const wire = [];
  class FakeWS { constructor(u) { this.u = u; setTimeout(() => this.onopen && this.onopen(), 1); }
    send(b) { wire.push([this.u, b.length]); setTimeout(() => this.onmessage && this.onmessage({ data: '1' }), 1); } close() {} }
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    ...pageTimers(t), console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date, JSON, BigInt,
    WebSocket: FakeWS, crypto: { subtle: { sign: async (_a, _k, bytes) => ed25519.sign(bytes, session) } },
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage: null,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: seats.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      // the round started 3 s ago (its signed contract otherwise as dayContract builds it), the entry joins at tick 0: the run is on now
      seats, round: { ...contract, startTimeMs: BigInt(Date.now() - 3000), gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {}, step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  const O = () => W.ARENA_OPR_HOSTED;
  for (let i = 0; i < 100 && !(O().run || O().stopped); i++) await new Promise((r) => setTimeout(r, 50));
  console.log('stopped:', O().stopped, '| run:', O().run ? 'started, joinTick ' + O().run.joinTick : 'none');
  assert.equal(O().stopped, undefined, `one seat's wrong entry stopped the run: ${O().stopped}`);
  assert.ok(O().run, 'the run starts from the six honest seats\' entry');
});
