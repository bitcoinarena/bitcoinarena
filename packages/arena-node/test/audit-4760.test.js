// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4760 (from audit wf20 c1-page-opr-1; P5, no limits; one malicious seat against the player page): the hosted Orange Pill Run client reads every seat's
// GET /day-board with getJson() = fetch(...).then((r) => r.json()) - no cap on the answer's size (hosted-run.js getJson / boards; the same
// unbounded read in entryAt's arrayBuffer() and in sayAt's /play socket answers). ONE seat of seven answers GET /day-board with a JSON body
// padded by whitespace (here 96 MB; on the wire a gzip bomb: Content-Encoding gzip turns ~0.1 MB into hundreds of MB inside the 6 s timeout):
// the page takes in and parses the whole body on its main thread, at the level read before the run and on every replay poll after it.
// On a phone tab that is an out-of-memory kill before the run starts, and again after every reload - the player's day attempt is lost.
// SAFE: the page stops reading one seat's answer past a bound (a day board is a few hundred KB at most) and treats it like a seat that did not answer.
// (harness copied from wf20-c1-pat-opr-1: the LIVE built script tools/hosted-games/opr.js run in a vm with a fake DOM)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519.js';
const OPR_SCRIPT = 'tools/hosted-games/opr.js';   // tools/hosted-games/opr-build.mjs OPR_SCRIPT
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { encodeTranscript } from '../../arena-protocol/src/transcript.js';
import { entryId, encodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { startDeadlineOf } from '../../arena-protocol/src/first-mark.js';
import { dayEntryCloseMs, DAY_ROUND_MS } from '../../arena-protocol/src/day-round.js';
import { OPR_CORE_HASH, OPR_CONFIG_HASH } from '../../orange-pill-run/plugin/opr.js';

const DAY0 = 1796083200000n;
// arena-protocol/test/day-round-3990.test.js dayContract, without its signed test manifest (that file loads the Next Block tree)
function dayContract() {
  const b = (n) => new Uint8Array(32).fill(n);
  const c = { protocolVersion: 40, networkId: NETWORK_ID_REGTEST, gameId: b(0x33), configHash: fromHex(OPR_CONFIG_HASH), simCoreHash: fromHex(OPR_CORE_HASH),
    startTimeMs: DAY0, entryCloseMs: 0n, objectionWindowMs: 600000n, custody: 'FEDERATION', federationId: b(0xfe), stakeExpiryBlocks: 144,
    slashMinimumServed: 20, slashRemainder: 'SPLIT', donationSetId: b(0xd0), censusHeight: 1000, censusConfirmations: 6, censusRoot: b(2),
    committeeTimeMs: DAY0 - 3600000n, randomnessRule: 'bitcoin-block-hash', publicationRelays: ['wss://r.example'], gameVerifySlots: 7, settlementSlots: 7,
    stakeMsat: 0n, bondMinSats: 50000n, blockTicks: 10800, exposureReference: 0, corridorHalfWidth: 0, spawnFreeRadius: 0, timeFloor: 0, timeCeil: 0,
    minScore: 0, rankNumerator: 3, rankDenominator: 4, nodes: [b(4)] };
  c.entryCloseMs = dayEntryCloseMs(DAY0, { dayMs: DAY_ROUND_MS, runTicks: c.blockTicks, deadlineTicks: startDeadlineOf(c) });
  return c;
}
const ROOT = new URL('../../../', import.meta.url).pathname;
const req = createRequire(import.meta.url);
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));

async function runFinish(badBoard, padMb = 0, pulled = { bytes: 0 }) {
  const contract = dayContract(), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 2 ** 30,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 1 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const end = new Date(Date.now() + 6 * 3600e3).toISOString();
  const honest = { day: { start: '2026-12-01T00:00:00.000Z', end, attempts: 5, runTicks: 60 }, level: { seed, levelHash: 'ab', candles: cents },
    runs: [{ entryId: eid, outcome: 'FAILED', score: 12 }], boards: { players: [{ rank: 1, player: '51'.repeat(32), score: 12, outcome: 'FAILED', entryId: eid }], automated: [] } };
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5', 'http://s6', 'http://s7'];
  const steps = [], said = {};
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0, classList: { add() {}, remove() {} } },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; if (k === 'textContent') said[id] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: el('body') };
  const lib = req(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/transcript?')) return new Response(encodeTranscript({ roundId: fromHex(rid), entryId: fromHex(eid), batches: [], marks: [] }));   // a seat that holds nothing of the run yet (kanban #6084)
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(e));
    if (s.includes('/day-board?round=')) {
      if (!s.startsWith('http://s7') || !padMb) return new Response(JSON.stringify(s.startsWith('http://s7') ? badBoard(honest) : honest));
      const tail = new TextEncoder().encode(JSON.stringify(honest)), pad = new Uint8Array(1 << 20).fill(0x20);
      let sent = 0;
      return new Response(new ReadableStream({ pull(c) { if (sent < padMb) { sent++; pulled.bytes += pad.length; c.enqueue(pad); } else { pulled.bytes += tail.length; c.enqueue(tail); c.close(); } } }));
    }
    return new Response('no', { status: 404 }); };
  // the tab's own kept run (a reload after the run's last batch went out): the run is over, finish() runs at once
  const kept = JSON.stringify({ v: 1, presses: [], sentTo: 60, prev: '11'.repeat(32), prevMark: '22'.repeat(32), receipts: 7 });
  const sessionStorage = { getItem: (k) => (k === 'arena.hosted.opr.' + eid ? kept : null), setItem() {} };
  const errors = [];
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame() {}, setTimeout, clearTimeout, console, fetch: fetchStub, Response, AbortSignal, TextEncoder, TextDecoder, Uint8Array, Promise, Math, Date, JSON, BigInt,
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: seats.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      seats, round: { ...contract, startTimeMs: contract.startTimeMs, gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  const onRej = (r) => errors.push(String(r && r.message || r));
  process.on('unhandledRejection', onRej);
  try {
    runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
    for (let i = 0; i < 200 && !steps.some(([s]) => s === 'shown' || s === 'replayed') && !W.ARENA_OPR_HOSTED.stopped; i++) await new Promise((r) => setTimeout(r, 50));
  } finally { process.off('unhandledRejection', onRej); }
  return { steps, errors, O: W.ARENA_OPR_HOSTED, said, pulled };
}


test('kanban #4760: one seat\'s 96 MB GET /day-board answer is not read in whole by the player page', { timeout: 120000 }, async () => {
  const pulled = { bytes: 0 };
  const { steps, errors } = await runFinish((h) => h, 96, pulled);
  const lv = steps.find(([s]) => s === 'level'), rep = steps.find(([s]) => s === 'replayed');
  console.log('FACTS:', JSON.stringify({ steps: steps.map(([s]) => s), levelSeats: lv && lv[1].seats, replayAgreeing: rep && rep[1] && rep[1].agreeing,
    bytesReadFromOneSeat: pulled.bytes, mb: (pulled.bytes / 1048576).toFixed(1), errors }));
  assert.ok(lv, 'the run got to its level (harness)');
  assert.equal(errors.length, 0, 'no unhandled rejection');
  assert.ok(lv[1].seats >= 5 && lv[1].seats <= 6, `the level as the honest seats name it, the padded seat not counted (${lv[1].seats})`);
  assert.ok(pulled.bytes <= 8 * 1048576,
    `the page read ${(pulled.bytes / 1048576).toFixed(1)} MB from ONE seat's GET /day-board answers and took the padded board as a valid one (level named by ${lv[1].seats} seats, replay agreed by ${rep && rep[1] && rep[1].agreeing})`);
});
