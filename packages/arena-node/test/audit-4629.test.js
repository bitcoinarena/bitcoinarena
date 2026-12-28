// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c0-page-opr #1 (audit, one malicious seat against the player page): the hosted Orange Pill Run client sends its batches and marks
// through ONE chain (hosted-run.js cut(): chain = chain.then(...deliver...)), and deliver() waits on Promise.all over EVERY seat, each message
// tried 3 times with a 20 s socket timeout and a 1.5 s pause. One seat that takes the /play socket and never answers holds each cut ~64.5 s
// per message, so the NEXT batch and the run's last mark reach the honest seats minutes behind the round's clock. The honest seats refuse
// a mark more than MARK_LAG_TICKS + the start deadline (600 + 900 ticks, 25 s) behind the round clock (round.js, kanban #3704) and the
// refusal is final (#4275): the honest player's run gets no receipt of its last mark from any honest seat - one of 7 seats voids the run.
// SAFE: the honest seats get every batch and mark of an on-time run within the lag bound, whatever one seat does (a seat's slowness only
// delays that seat's own copy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
const OPR_SCRIPT = 'tools/hosted-games/opr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { ticksForMs } from '../../arena-protocol/src/tick.js';
import { MARK_LAG_TICKS } from '../src/round.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));
const DAY0 = 1796083200000n;
const RUN = 700;   // three cuts: [0,60) + mark, [60,660), [660,700) + the run's last mark
function dayContract(startMs = DAY0, blockTicks = RUN) {
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: b32(0x6a), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: startMs, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b32(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b32(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b32(2),
    committeeTimeMs: startMs - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b32(4)] };
  c.entryCloseMs = dayEntryCloseMs(startMs, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}

/** Plays one on-time run in the built hosted script on a virtual clock; `hang` the seat that takes sockets and never answers (or null). */
async function playRun(hang) {
  let off = 0; const vnow = () => Date.now() + off;
  // long timers (the 20 s socket timeout, the 1.5 s retry pause, the board's waits) pass in 20 ms of real time and move the clock by their length,
  // but never while an honest seat's answer is on its way: held up for 20 ms on a busy runner, it came after its own time limit and the message was
  // sent twice (kanban #7692)
  let onTheWay = 0;
  const soon = (f) => { onTheWay++; setTimeout(() => { onTheWay--; f(); }, 1); };
  const long = (f, ms) => { const t = setInterval(() => { if (onTheWay) return; clearInterval(t); off += ms; f(); }, 20); return t; };
  const vSetTimeout = (f, ms = 0) => (ms >= 1000 ? long(f, ms) : setTimeout(f, ms));
  class VDate extends Date { constructor(...a) { if (a.length) super(...a); else super(vnow()); } static now() { return vnow(); } }
  const contract = dayContract(DAY0), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const board = { day: { start: '2026-12-01T00:00:00.000Z', end: '2099-12-02T00:00:00.000Z', attempts: 5, runTicks: RUN }, level: { seed, levelHash: 'ab', candles: cents },
    runs: [{ entryId: eid, outcome: 'CRASHED', score: 0 }], boards: { players: [], automated: [] } };
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const steps = [];
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: { classList: { add() {}, remove() {} } } };
  const lib = req(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(e));
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(eid), batches: [], marks: [] }));   // a seat that holds nothing of the run yet (kanban #6084)
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(board));
    return new Response('no', { status: 404 }); };
  // the seats' /play: honest seats answer at once (a batch's index, a mark's receipt); `hang` opens the socket and says nothing
  const got = new Map();   // seat -> [virtual ms each message arrived]
  class FakeWS { constructor(u) { this.u = u; soon(() => this.onopen && this.onopen()); }
    send() { const seat = this.u.slice(5, 7); const at = got.get(seat) || []; at.push(vnow()); got.set(seat, at);
      if (seat === hang) return;
      const reply = at.length % 2 === 1 && at.length !== 2 ? '0' : new Uint8Array(SIGNED_RECEIPT_BYTES).fill(0x11).buffer;
      soon(() => this.onmessage && this.onmessage({ data: reply })); }
    close() {} }
  const startMs = vnow() + 300;
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame: (f) => setTimeout(() => f(vnow()), 5), setTimeout: vSetTimeout, clearTimeout, console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date: VDate, JSON, BigInt,
    WebSocket: FakeWS, crypto: { subtle: { sign: async (_a, _k, bytes) => ed25519.sign(bytes, session) } },
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage: null,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: seats.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      seats, round: { ...contract, startTimeMs: BigInt(startMs), gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {}, step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  const O = () => W.ARENA_OPR_HOSTED;
  for (let i = 0; i < 1200 && !(O().stopped || (O().result && O().result.receipts != null)); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(O().stopped, undefined, `stopped: ${O().stopped}`);
  assert.ok(O().result && O().result.receipts != null, 'the run finished');
  const s2 = got.get('s2');
  assert.equal(s2.length, 5, 'an honest seat got 3 batches and 2 marks');
  // the run's last mark (round tick joinTick 0 + RUN) as the honest seat's lag check sees it on arrival (round.js, round clock from 2026.0.39)
  const behind = Number(ticksForMs(BigInt(Math.max(0, Math.round(s2[4] - startMs)))).ticks) - RUN;
  return { behind, sAt: s2.map((t) => Math.round((t - startMs) / 1000)), receipts: O().result.receipts, needed: O().run.needed };
}

test('audit #4629 (wf20-c0-page-opr-1): one seat that never answers its /play socket makes the player\'s last mark too late for every honest seat', { timeout: 110000 }, async () => {
  const bound = MARK_LAG_TICKS + startDeadlineOf(dayContract());
  const control = await playRun(null);
  console.log('all seats answer: last mark', control.behind, 'ticks behind the round clock (bound', bound + ') | arrivals at s2 (s):', JSON.stringify(control.sAt));
  assert.ok(control.behind <= bound, 'control: an on-time run\'s last mark reaches the seats inside the lag bound');
  const attacked = await playRun('s1');
  console.log('s1 hangs: last mark', attacked.behind, 'ticks behind the round clock (bound', bound + ') | arrivals at honest s2 (s):', JSON.stringify(attacked.sAt),
    '| receipts the page counts', attacked.receipts, 'needed', attacked.needed);
  assert.ok(attacked.behind <= bound, `one silent seat holds the honest seats' copy of the run: the last mark reaches them ${attacked.behind} ticks behind the round clock, past the ${bound} they receipt - the run is refused for lag by every honest seat`);
});
