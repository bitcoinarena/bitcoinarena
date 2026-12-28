// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf20 c2-longrun-opr #1 (audit, angle: restart after a mid-operation crash; P11/P6 on the hosted client's own resume): the hosted Orange Pill
// Run client says "A reload goes on: ... ticks played but not yet sent are not kept - after a reload they are played again as no input, and
// nothing of them was ever sent" (hosted-run.js / hosted-plan.js keptRun). That is not so: cut() signs a batch (and its mark) and delivers it
// to every seat, and only AFTER deliver() has waited on Promise.all over all seats does keep() write sentTo/prev/prevMark to the tab's
// storage. A tab that dies (reload, phone kills the tab, crash) while deliver() still waits - ~64 s per message when ONE seat takes the /play
// socket and never answers - comes back without those ticks: it replays them as no input and SIGNS A SECOND, DIFFERENT batch and mark for
// the same ticks under the same session key. The honest seats that already hold the first ones refuse the second chain ("does not follow the
// chain head") and store the two marks at one tick as a §13B equivocation proof (round.js putCheckpoint -> equivocations, published):
// the honest player's entry is FORFEIT (twoFirstMarks) for a reload.
// SAFE: after a reload the client never signs a second, different batch or mark for ticks it already signed and sent; it re-sends what it
// sent (or goes on from it), so no two of its marks prove an equivocation.
// kanban #4773 (adapted from wf20-c2-longrun-opr-1): since #4629 a cut is reported once `needed` (5 of 7) seats took it, so ONE silent seat
// no longer holds keep() back; THREE silent seats (s1, s3, s4) do - and in any case the window is at least one round-trip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { SIGNED_RECEIPT_BYTES } from '../../arena-protocol/src/receipt.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { isSignedBatchFrame, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { splitSigned, decodeCheckpoint, checkpointId, provesEquivocation, SIGNED_CHECKPOINT_BYTES } from '../../arena-protocol/src/checkpoint.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';

const OPR_SCRIPT = 'tools/hosted-games/opr.js';
const ROOT = new URL('../../../', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));
const DAY0 = 1796083200000n;
const RUN = 700;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

// one round, one entry, one session key: the login page hands the same entry over again after a reload
const contract = dayContract(DAY0), rid = toHex(roundId(contract));
const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
const E = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
  worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
  feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
const EID = toHex(entryId(E));
const SEATS = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];

// what a seat holds of the run: the batches it answered, chained. A seat answers what it holds, so a load that reaches its ask after the round's start
// goes on (kanban #7828: with a 404 here it stopped at "0 of 5" - the first load on a slow machine, the second load always, which then sent nothing)
function heldBy(seat, inbox) {
  const batches = [], sigs = []; let head = '00'.repeat(32);
  for (const m of inbox) {
    if (m.seat !== seat || !m.answered || !isSignedBatchFrame(m.b)) continue;
    const s = splitSignedBatch(m.b);
    if (toHex(s.batch.previousHash) !== head) continue;   // a seat does not take a second chain
    batches.push(s.batch); sigs.push(...s.signature); head = toHex(s.id);
  }
  return { batches, sigs: Uint8Array.from(sigs) };
}

/** One page load of the built hosted script. `hang` a seat that opens the socket and never answers; `press` the player holds jump at the run's start. */
function pageLoad({ tab, startMs, hang, press, inbox }) {
  const ctl = { dead: false, steps: [] };
  let off = 0; const vnow = () => Date.now() + off;
  const vSetTimeout = (f, ms = 0) => (ms >= 1000 ? setTimeout(() => { if (ctl.dead) return; off += ms; f(); }, 20) : setTimeout(() => { if (!ctl.dead) f(); }, ms));
  class VDate extends Date { constructor(...a) { if (a.length) super(...a); else super(vnow()); } static now() { return vnow(); } }
  const candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const board = { day: { start: '2026-12-01T00:00:00.000Z', end: '2099-12-02T00:00:00.000Z', attempts: 5, runTicks: RUN }, level: { seed, levelHash: 'ab', candles: cents },
    runs: [], boards: { players: [], automated: [] } };
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: { classList: { add() {}, remove() {} } } };
  const lib = req(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(E));
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(board));
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(EID), batches: heldBy(s.slice(7, 9), inbox).batches, marks: [] }));
    if (s.includes('/batch-signatures?')) return new Response(heldBy(s.slice(7, 9), inbox).sigs);
    return new Response('no', { status: 404 }); };
  class FakeWS { constructor(u) { this.u = u; setTimeout(() => { if (!ctl.dead && this.onopen) this.onopen(); }, 1); }
    send(bytes) { if (ctl.dead) return; const seat = this.u.slice(5, 7), b = new Uint8Array(bytes);
      const answered = ![].concat(hang || []).includes(seat);
      inbox.push({ seat, b: Uint8Array.from(b), load: ctl.name, answered });
      // load 1 dies as its first mark reaches s2: the 10 ms look below comes too late when a late start lets the test clock run the whole run
      if (ctl.name === 'load1' && seat === 's2' && inbox.filter((m) => m.load === 'load1' && m.seat === 's2').length === 2) ctl.dead = true;
      if (!answered) return;
      const reply = isSignedBatchFrame(b) ? '0' : new Uint8Array(SIGNED_RECEIPT_BYTES).fill(0x11).buffer;
      setTimeout(() => { if (!ctl.dead && this.onmessage) this.onmessage({ data: reply }); }, 1); }
    close() {} }
  const listeners = {};
  const W = { document: doc, addEventListener: (t, f) => { (listeners[t] ||= []).push(f); }, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame: (f) => setTimeout(() => { if (!ctl.dead) f(vnow()); }, 5), setTimeout: vSetTimeout, clearTimeout, console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date: VDate, JSON, BigInt,
    WebSocket: FakeWS, crypto: { subtle: { sign: async (_a, _k, bytes) => ed25519.sign(bytes, session) } },
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage: tab,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: EID, hoster: 'aa'.repeat(32), rank: 1, committee: SEATS.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      seats: SEATS, round: { ...contract, startTimeMs: BigInt(startMs), gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), sessionKey: {},
      step: (s, x) => { ctl.steps.push([s, x]);
        // the player holds jump for the run's first ~0.3 s, then lets go
        if (s === 'running' && press) { for (const f of listeners.keydown || []) f({ code: 'Space', repeat: false, preventDefault() {} });
          setTimeout(() => { for (const f of listeners.keyup || []) f({ code: 'Space' }); }, 300); } },
      back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  ctl.O = () => W.ARENA_OPR_HOSTED;
  return ctl;
}

const marksOf = (msgs) => msgs.filter((m) => !isSignedBatchFrame(m.b) && m.b.length === SIGNED_CHECKPOINT_BYTES)
  .map((m) => { const c = decodeCheckpoint(splitSigned(m.b).body); return { load: m.load, tick: c.tick, id: toHex(checkpointId(c)), bytes: m.b }; });
const batchesOf = (msgs) => msgs.filter((m) => isSignedBatchFrame(m.b)).map((m) => { const s = splitSignedBatch(m.b);
  return { load: m.load, first: s.batch.firstTick, prev: toHex(s.batch.previousHash), id: toHex(s.id), jumps: s.batch.ticks.filter((w) => w[0] === 1).length }; });

test('wf20-c2-longrun-opr-1: a reload while a cut is still being delivered makes the hosted client sign a second, different first mark (a §13B equivocation)', { timeout: 120000 }, async (t) => {
  const kept = new Map(), tab = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => { kept.set(k, String(v)); } };
  const inbox = [], loads = [];
  t.after(() => { for (const l of loads) l.dead = true; });   // a page left running keeps the file from ending
  const startMs = Date.now() + 4000;
  // LOAD 1: the player plays and presses; seats s1, s3, s4 take the /play socket and never answer, so deliver() of the first cut waits on them
  const one = pageLoad({ tab, startMs, hang: ['s1', 's3', 's4'], press: true, inbox }); one.name = 'load1'; loads.push(one);
  for (let i = 0; i < 2000; i++) {
    if (one.O() && one.O().stopped) break;
    if (inbox.filter((m) => m.load === 'load1' && m.seat === 's2').length >= 2) break;
    await sleep(10);
  }
  assert.equal(one.O().stopped, undefined, `load 1 stopped: ${one.O().stopped}`);
  const load1AtS2 = inbox.filter((m) => m.load === 'load1' && m.seat === 's2');
  assert.equal(load1AtS2.length, 2, 'the honest seat s2 got the first batch and the first mark of load 1');
  // THE TAB DIES (reload / OS kill) while deliver() still waits on s1: nothing more of load 1 runs
  one.dead = true;
  console.log('kept in the tab at the crash:', JSON.stringify([...kept.keys()]));
  // LOAD 2: the same entry handed over again; the player is not pressing now
  const two = pageLoad({ tab, startMs, hang: null, press: false, inbox }); two.name = 'load2'; loads.push(two);
  for (let i = 0; i < 2000; i++) {
    if (two.O() && two.O().stopped) break;
    if (marksOf(inbox.filter((m) => m.load === 'load2' && m.seat === 's2')).length >= 1) break;
    await sleep(10);
  }
  // load 2 went on and sent: without this, "no second chain" is also true of a load that stopped
  assert.equal(two.O().stopped, undefined, `load 2 stopped: ${two.O().stopped}`);
  assert.ok(marksOf(inbox.filter((m) => m.load === 'load2' && m.seat === 's2')).length, 'load 2 sent the honest seat s2 a mark');
  const atS2 = inbox.filter((m) => m.seat === 's2');
  const bs = batchesOf(atS2), ms = marksOf(atS2);
  console.log('batches at honest seat s2:', JSON.stringify(bs.map((b) => [b.load, b.first, b.prev.slice(0, 8), b.id.slice(0, 8), 'jumps ' + b.jumps])));
  console.log('marks at honest seat s2:', JSON.stringify(ms.map((m) => [m.load, m.tick, m.id.slice(0, 8)])));
  // two different batches naming one parent: the second chain the seats refuse ("does not follow the chain head")
  const forks = bs.filter((b) => bs.some((c) => c !== b && c.prev === b.prev && c.id !== b.id));
  // two different marks at one tick: a portable §13B proof against the honest player
  const pairs = [];
  for (const a of ms) for (const b of ms) if (a !== b && a.tick === b.tick && a.id !== b.id && a.load < b.load) pairs.push([a, b]);
  let proof = null;
  if (pairs.length) proof = await provesEquivocation(pairs[0][0].bytes, pairs[0][1].bytes, pub, (sig, msg, pk) => ed25519.verify(sig, msg, pk));
  console.log('second chain:', forks.length ? 'yes' : 'no', '| marks at one tick with two ids:', pairs.length, '| provesEquivocation:', JSON.stringify(proof));
  assert.equal(forks.length, 0, 'after a reload the client signed a second, different batch for ticks it had already signed and sent');
  assert.equal(pairs.length, 0, `after a reload the client signed a second, different mark at tick ${pairs.length ? pairs[0][0].tick : '-'} - an equivocation proof (${JSON.stringify(proof)}) that forfeits the honest player's entry`);
});
