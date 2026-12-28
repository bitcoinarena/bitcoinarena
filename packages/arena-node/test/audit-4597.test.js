// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4597 (from wf20 c0-pat-opr #1) (P8 trusted single source): the hosted Orange Pill Run client paints the day's board, its 'final' flag and the
// player's rank from the FIRST seat that answers GET /day-board (unsigned). One seat out of 7 shows the player a forged board marked final.
// SAFE BEHAVIOUR: the board shown (final flag, rank) is what enough seats agree on, never one seat's word.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
// the LIVE hosted client: Orange Pill Run v2's game script (hosted-v2 package, the one manifest v2 names)
const OPR_SCRIPT = 'tools/hosted-games/opr.js';   // the built game script (kanban #4597: the source hosted-v2's asset was built from, rebuilt)
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { MANIFEST_V2 } from '../../orange-pill-run/plugin/orange-pill-run-v2.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';
import { agreedBoard } from '../../orange-pill-run/client/src/hosted-plan.js';
import { dayRanking } from '../../arena-protocol/src/day-round.js';
const DAY0 = 1796083200000n;
const dayContract = () => ({ protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: gameIdOf(MANIFEST_V2), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
  startTimeMs: DAY0, entryCloseMs: DAY0 + 80000000n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: new Uint8Array(32).fill(0xfe), stakeExpiryBlocks: 144,
  slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: new Uint8Array(32).fill(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: new Uint8Array(32).fill(2),
  committeeTimeMs: DAY0 - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
  stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
  minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [new Uint8Array(32).fill(4)] });

const require = createRequire(import.meta.url);
const ROOT = new URL('../../../', import.meta.url).pathname;
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));

test('audit-4597: one seat\'s unsigned /day-board decides the board, its final flag and the rank the hosted OPR client shows', async (t) => {
  const contract = dayContract(), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const me = toHex(b32(0x51));
  const day = { start: '2026-12-01T00:00:00.000Z', end: '2099-01-01T00:00:00.000Z', attempts: 5, runTicks: 60 };
  const level = { seed, levelHash: 'ab', candles: cents };
  // the run as every seat replayed it (all agree) - the honest board: this player first of two, provisional
  const runs = [{ entryId: eid, outcome: 'FAILED', score: 0 }];
  // the other player's row ties on score and ticks, so the lower entry id ranks first: this player's is random, the other's sorts last (kanban #7828)
  const honest = { day, level, runs, final: false, boards: { players: [{ rank: 1, player: me, score: 0, outcome: 'FAILED', entryId: eid }, { rank: 2, player: 'cd'.repeat(32), score: 0, outcome: 'FAILED', entryId: 'ff'.repeat(32) }], automated: [] } };
  // seat 1 (one of 7): the same level, the same run row, but a forged board marked FINAL with the player pushed to rank 99
  const forged = { ...honest, final: true, boards: { players: [...Array.from({ length: 98 }, (_, i) => ({ rank: i + 1, player: 'ff'.repeat(32), score: 9999, outcome: 'DELIVERED', entryId: 'f' + String(i).padStart(63, '0') })),
    { rank: 99, player: me, score: 0, outcome: 'FAILED', entryId: eid }], automated: [] } };
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const steps = [], said = {};
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0, classList: { add() {}, remove() {} } },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; if (k === 'textContent') said[id] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: el('body') };
  const lib = require(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(eid), batches: [], marks: [] }));   // a seat that holds nothing of the run yet (kanban #6084)
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(e));
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(s.startsWith('http://s1/') ? forged : honest));
    return new Response('no', { status: 404 }); };
  // the page's timers, stopped once the test has read the board (its signed-result loop would otherwise keep the test file alive for 15 min)
  let ended = false; const timers = new Set();
  const later = (f, ms) => { if (ended) return 0; const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); return t; };
  t.after(() => { ended = true; for (const x of timers) clearTimeout(x); timers.clear(); });
  class WS { constructor() { later(() => this.onopen && this.onopen(), 0); } send() { later(() => this.onmessage && this.onmessage({ data: '1' }), 0); } close() {} }
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame: (f) => later(() => f(performance.now()), 0), setTimeout: later, clearTimeout, console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date, JSON, BigInt,
    performance, WebSocket: WS, crypto: { subtle: { sign: async () => new Uint8Array(64).buffer } },
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null,
    // the round began long ago: the run was played, and this tab kept it (a run that never began is refused at once since kanban #6084)
    sessionStorage: { getItem: (k) => (k === 'arena.hosted.opr.' + eid ? JSON.stringify({ v: 1, presses: [], sentTo: 10800, prev: '00'.repeat(32), prevMark: '00'.repeat(32), receipts: 5, pending: [] }) : null), setItem() {} },
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: seats.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      seats, round: { ...contract, startTimeMs: contract.startTimeMs, gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {}, step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  const O = () => W.ARENA_OPR_HOSTED;
  for (let i = 0; i < 400 && !O().stopped && !steps.some(([s]) => s === 'replayed'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(O().stopped, undefined, `stopped: ${O().stopped}`);
  assert.ok(steps.some(([s]) => s === 'replayed'), 'the run was played and replayed: ' + JSON.stringify(steps.map(([s]) => s)));
  assert.equal(O().result.seats.agreeing, 7, 'all seven seats agree on the run itself');
  // what the player is shown: 6 of 7 seats say provisional, rank 1 of 2 (copied out of the page's realm for deepEqual)
  assert.deepEqual({ ...O().board }, { final: false, players: 2, rank: 1 }, 'the board shown is the one 6 of 7 seats hold, not seat 1\'s forged FINAL board');
  assert.doesNotMatch(String(said.bLine), /final/, 'no seat alone marks the day\'s board final');
});

test('audit-4597: the day-end board is final only when enough seats name the same final board (agreedBoard)', () => {
  const row = (rank, p) => ({ rank, player: p.repeat(64), score: 0, outcome: 'FAILED', entryId: p.repeat(64) });
  const prov = { final: false, boards: { players: [row(1, 'a'), row(2, 'b')], automated: [] } };
  const fin = { final: true, boards: { players: [row(1, 'a'), row(2, 'b')], automated: [] } };
  const forged = { final: true, boards: { players: [row(1, 'f'), row(2, 'a')], automated: [] } };
  // one seat claiming final (the old day-end rule took the first final board) does not win against 6 provisional seats
  let r = agreedBoard([forged, prov, prov, prov, prov, prov, prov], 5);
  assert.equal(r.ok, true); assert.equal(r.board.final, false); assert.equal(r.seats, 6);
  // five seats with the same final board: final
  r = agreedBoard([fin, fin, fin, fin, fin, prov, forged], 5);
  assert.equal(r.ok, true); assert.equal(r.board.final, true); assert.equal(r.seats, 5);
  // five name both rows, three of them as final: the rows are shown, the board is not final, the one seat's own row is not on it
  r = agreedBoard([fin, fin, fin, prov, prov, forged, null], 5);
  assert.equal(r.ok, true); assert.equal(r.board.final, false); assert.deepEqual(r.board.boards.players.map((x) => [x.rank, x.player[0]]), [[1, 'a'], [2, 'b']]);
  // split seats name no row at all: nothing is shown
  const other = { final: false, boards: { players: [row(1, 'f'), row(2, 'e')], automated: [] } };
  r = agreedBoard([fin, fin, fin, other, other, other, other], 5);
  assert.equal(r.ok, false); assert.match(r.why, /do not name the same runs/);
  assert.equal(agreedBoard([null, {}, { boards: { players: 'x' } }], 1).ok, false);
});

test('#6083 two runs, each missing at two other seats: both count at five seats and both are on the board, ranked as a seat ranks them', () => {
  const run = (p, score) => ({ entryId: p.repeat(64), player: p.repeat(64), score, endTick: 100, outcome: 'DELIVERED', bot: { score: 0 } });
  const board = (missing) => ({ final: false, boards: dayRanking([run('a', 30), run('b', 20), run('c', 10)].filter((r) => !missing.includes(r.player[0])), {}) });
  const five = [[], [], [], ['a'], ['a'], ['b'], ['b']].map(board), r = agreedBoard(five, 5);
  assert.equal(r.ok, true, r.why);
  assert.deepEqual(r.board.boards.players.map((x) => [x.rank, x.player[0], x.score]), [[1, 'a', 30], [2, 'b', 20], [3, 'c', 10]]);
  assert.equal(r.whole, false, 'three seats name exactly this: the rest is waited for');
  assert.equal(agreedBoard([[], [], [], [], [], ['a'], ['a']].map(board), 5).whole, true);
});
