// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4700 (from wf20 c1-pat-opr-1) (P4, one of k-of-n blocks all): after the run the hosted Orange Pill Run client reads every seat's
// GET /day-board and maps each through runOf / boardRows. ONE seat of seven answering `runs` (or its board lists) as a non-array threw a
// TypeError inside finish(): the six honest seats' agreeing replay was never shown, nor the committee's signed result.
// SAFE BEHAVIOUR: such a seat counts as one that does not list the run; the client reaches 'replayed' with the six honest seats' agreement.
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
import { runOf, boardRows } from '../../orange-pill-run/client/src/hosted-plan.js';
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

async function play(t, bad) {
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
  const honest = { day, level, runs, final: false, boards: { players: [{ rank: 1, player: me, score: 0, outcome: 'FAILED', entryId: eid }, { rank: 2, player: 'cd'.repeat(32), score: 0, outcome: 'FAILED', entryId: 'ee'.repeat(32) }], automated: [] } };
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
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(s.startsWith('http://s7/') ? bad(honest) : honest));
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
  const errors = [], onRej = (r) => errors.push(String((r && r.message) || r));
  process.on('unhandledRejection', onRej); t.after(() => process.off('unhandledRejection', onRej));
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  const O = () => W.ARENA_OPR_HOSTED;
  for (let i = 0; i < 400 && !O().stopped && !errors.length && !steps.some(([s]) => s === 'shown'); i++) await new Promise((r) => setTimeout(r, 50));
  return { steps, errors, O: O() };
}

test('audit-4700 (control): with seven honest boards the client shows the replay, 7 agree', async (t) => {
  const { steps, errors, O } = await play(t, (h) => h);
  const rep = steps.find(([s]) => s === 'replayed');
  assert.ok(rep, `steps: ${steps.map(([s]) => s).join(',')}; page errors: ${errors.join(' | ')}`);
  assert.equal(O.result.seats.agreeing, 7);
});

for (const [name, bad, agree = 6] of [['runs: 1', (h) => ({ ...h, runs: 1 })],
  ['runs: "x"', (h) => ({ ...h, runs: 'x' })], ['runs: [null]', (h) => ({ ...h, runs: [null] })],
  ['boards.players: 1', (h) => ({ ...h, boards: { players: 1, automated: 1 } }), 7]]) {
  test(`audit-4700: one seat answering ${name} does not stop the client showing the six honest seats' replay`, async (t) => {
    const { steps, errors, O } = await play(t, bad);
    const rep = steps.find(([s]) => s === 'replayed');
    assert.ok(rep, `the client never shows the seats' replay; steps: ${steps.map(([s]) => s).join(',')}; page errors: ${errors.join(' | ')}`);
    assert.equal(errors.length, 0, errors.join(' | '));
    assert.equal(O.result.seats.agreeing, agree);   // the seat with a junk board still lists the run itself
    assert.equal(O.board.players, 2);
  });
}

test('audit-4700: runOf and boardRows treat a non-array list or a non-object row as none', () => {
  for (const runs of [1, 'x', {}, true, [null, 3]]) assert.equal(runOf({ runs }, 'ab'), null);
  assert.deepEqual({ ...runOf({ runs: [null, { entryId: 'ab', outcome: 'FAILED' }] }, 'ab') }, { entryId: 'ab', outcome: 'FAILED' });
  for (const players of [1, 'x', {}, [null, 7]]) { const r = boardRows({ boards: { players, automated: players } }, 'aa'); assert.equal(r.rows.length, 0); assert.equal(r.own, null); }
  assert.equal(boardRows({ boards: { automated: 5 } }, 'aa', { automated: true }).rows.length, 0);
});
