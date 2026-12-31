// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// ORANGE PILL RUN AS A HOSTED CLIENT (kanban #3991 part 2, #3926 step 6, spec §25A.8, §25B): the game's one HTML file a node serves at /play for a
// day round's entry - its game script built from the game's tree and held to it, its look the game's own; its first manifest names it; the run
// is cut into signed batches and marks as the devnet's player sends them (devnet.mjs play-day), and a day round's seat takes them, receipts
// the marks and replays the run to the core's own result; the run is played on the round's clock and never ahead of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ed25519 } from '@noble/curves/ed25519.js';
import { GAMES, clientHtml, clientHash, scriptsOf, buildPackage, registrationOf } from '../../../tools/hosted-games/client.mjs';
import { oprScript, OPR_SCRIPT } from '../../../tools/hosted-games/opr-build.mjs';
import { oprBody } from '../../../tools/manifest-v40.mjs';
import { inlineHashes, playCsp } from '../src/hosted-client.js';
import { assetRefsOf } from '../src/plugin-check.js';
import { handoffEntersInGame } from '../../arena-client/src/handoff.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { signedBatchOf, splitSignedBatch } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryId, encodeEntryContract, decodeEntryContract, roundId } from '../../arena-protocol/src/contracts.js';
import { createRequire } from 'node:module';
const require3991 = createRequire(import.meta.url);
import { schnorr } from '@noble/curves/secp256k1.js';
import { entryProofDigest, dayEntryPlayerDigest } from '../../arena-protocol/src/entry-proof.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { ticksGone } from '../../arena-protocol/src/day-round.js';
import { COPIED_RUN_RULE_HASH_40 } from '../../arena-protocol/src/copied-run.js';
import { cutsOf, batchEnd, marksAt, dueMs, ticksDue, batchMessages, agreedLevel, boardRows, keptRun, readKept, heldAt, FIRST_MARK, LAG_MS }
  from '../../orange-pill-run/client/src/hosted-plan.js';
import { oprRegistration } from '../../orange-pill-run/plugin/opr.js';
import { CORE } from '../../orange-pill-run/src/sim/core.js';
import * as sim from '../../orange-pill-run/src/sim/index.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { readTranscript } from '../src/transcript-read.js';
import { replay } from '../src/replay.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { OPR_TEST_MANIFEST, dayContract } from '../../arena-protocol/test/day-round-3990.test.js';

const ROOT = new URL('../../../', import.meta.url).pathname;
const sha = (b) => createHash('sha256').update(b).digest('hex');
const b32 = (n) => new Uint8Array(32).fill(n);
const DAY0 = 1796083200000n;
const DAY = JSON.parse(readFileSync(join(ROOT, 'packages/orange-pill-run/test/fixtures/prototype-day.json'), 'utf8'));

// THE SCRIPT IS VERSION 4'S, AND THE TREE IS AHEAD OF IT: a game version is frozen with its script, so what the tree's sources gained since reaches
// players only with the game's next version, whose script is built again (kanban #7578). Then this case goes red, and its rule is once more that
// the file is what the tree builds: sha(await oprScript()) equal to the file's.
test('#3991 the game script is the one kept with version 4, older than the game\'s tree', async () => {
  const kept = sha(readFileSync(join(ROOT, OPR_SCRIPT)));
  assert.equal(kept, 'a25dc3f3680d0e14d62a6edd9a19dc5a85982bc416082fd09dcc90f4dcbb597a', 'tools/hosted-games/opr.js changed: that is a new version of the game (kanban #7578)');
  assert.notEqual(sha(await oprScript()), kept, 'the tree builds the kept file again: hold it to the tree (kanban #7578)');
});

test('#3991 the client names the game script, its look is the game\'s own, nothing from elsewhere', () => {
  // THE OTHER GAMES' CLIENTS AS THEY STAND BEFORE THIS ONE IS BUILT (kanban #3919): pinned as constants they moved with every page bundle and
  // app pin (a hosted client carries arena-client.js by hash) - the point is that building this game's client does not move them
  const others = { rps: clientHash('rock-paper-scissors'), updown: clientHash('btc-updown-15m') };
  assert.ok(GAMES['orange-pill-run'], 'Orange Pill Run has a hosted client');
  const html = clientHtml('orange-pill-run'), t = html.toString('utf8'), s = scriptsOf('orange-pill-run');
  assert.deepEqual(s.map((x) => x.key), ['guard', 'curve', 'client', 'hosted', 'game']);
  assert.equal(s[4].path, OPR_SCRIPT);
  assert.deepEqual(assetRefsOf(html), new Set(s.filter((x) => !x.inline).map((x) => x.hash)));
  assert.equal(inlineHashes(html, 'script').length, 1, 'one inline script, the guard (kanban #6084), allowed by its hash');
  assert.equal(inlineHashes(html, 'style').length, 1);
  assert.doesNotMatch(t, /https?:\/\/(?!127\.0\.0\.1)|fonts\.googleapis|style="/, 'no font sheet, no outside address, no style attribute (the play policy allows none)');
  const csp = playCsp({ origin: 'http://127.0.0.1:9', client: html, peers: ['ws://127.0.0.1:10'] });
  assert.doesNotMatch(csp, /'unsafe-inline'|'unsafe-eval'/);
  // the look of the game's own page (its template's style), and every element the script asks for is in the file
  assert.ok(t.includes('#stage { flex: 1;'), 'the game\'s own style');
  const src = readFileSync(join(ROOT, 'packages/orange-pill-run/client/src/hosted-run.js'), 'utf8') + readFileSync(join(ROOT, 'packages/orange-pill-run/client/src/render.js'), 'utf8');
  const ids = new Set([...src.matchAll(/\$\("([A-Za-z]+)"\)|getElementById\("([A-Za-z]+)"\)/g)].map((m) => m[1] || m[2]));
  for (const id of ids) assert.match(t, new RegExp(`id="${id}"`), `#${id} is in the client`);
  // the same tree gives the same file; the other games' clients are not moved by this one
  assert.deepEqual(clientHtml('orange-pill-run'), html);
  assert.equal(clientHash('rock-paper-scissors'), others.rps);
  assert.equal(clientHash('btc-updown-15m'), others.updown);
});

test('#3991 Orange Pill Run\'s first manifest names its hosted client and only it; a node registers it with the package\'s files', () => {
  const body = oprBody();
  assert.deepEqual(body.clients.map(toHex), [clientHash('orange-pill-run')]);
  assert.equal(handoffEntersInGame(body), false, 'its entry is made on the login page (part 1), not in the game');
  const out = mkdtempSync(join(tmpdir(), 'opr3991-'));
  const p = buildPackage('orange-pill-run', out);
  assert.equal(p.client, clientHash('orange-pill-run'));
  const reg = oprRegistration(OPR_TEST_MANIFEST, registrationOf(out));
  assert.equal(reg.clientUrls.length, 1);
  assert.deepEqual(reg.assets.map((a) => a.hash), scriptsOf('orange-pill-run').filter((x) => !x.inline).map((x) => x.hash));
  assert.equal(oprRegistration(OPR_TEST_MANIFEST).clientUrls, undefined, 'without a package: no client');
});

test('#3991 the run\'s clock: a tick is stepped once due on the round\'s clock, never ahead; batches of 600 after a first of 60, marks at 60 and the end', () => {
  assert.deepEqual(cutsOf(10800).slice(0, 3), [[0, 60], [60, 660], [660, 1260]]);
  assert.deepEqual(cutsOf(10800).at(-1), [10260, 10800]);
  assert.deepEqual(cutsOf(45), [[0, 45]]);
  assert.deepEqual(cutsOf(700), [[0, 60], [60, 660], [660, 700]]);
  assert.equal(batchEnd(0), FIRST_MARK); assert.equal(batchEnd(660), 1260);
  assert.equal(marksAt(60, 700, false), true); assert.equal(marksAt(660, 700, false), false); assert.equal(marksAt(700, 700, true), true);
  const start = DAY0, join = 42000;
  assert.equal(ticksDue(start, join, dueMs(start, join, 0) + LAG_MS - 1, 10800), 0, 'nothing before the join tick');
  for (const t of [0, 1, 59, 600, 10799]) {
    const at = dueMs(start, join, t) + LAG_MS;
    assert.equal(ticksDue(start, join, at, 10800), t + 1, `tick ${t} at its due time`);
    assert.equal(ticksDue(start, join, at - 1, 10800), t, `tick ${t} not a ms before`);
    // the seat's own count: the round's ticks gone by then cover every stepped tick
    assert.ok(ticksGone(start, BigInt(at)) >= join + t);
  }
  assert.equal(ticksDue(start, join, dueMs(start, join, 20000), 10800), 10800, 'at most the run\'s length');
  // the run kept in the tab: the presses of the ticks sent, read back
  const k = readKept(JSON.parse(JSON.stringify(keptRun([[3, 9], [20, 60]], 60, new Uint8Array(32).fill(1), new Uint8Array(32).fill(2), 5))));
  assert.equal(k.sentTo, 60); assert.equal(heldAt(k.presses, 3), true); assert.equal(heldAt(k.presses, 9), false); assert.equal(k.receipts, 5);
  assert.equal(readKept({ v: 1, presses: [[3, 90]], sentTo: 60, prev: '00'.repeat(32), prevMark: '00'.repeat(32) }), null, 'a press past the ticks sent');
});

test('#3991 the level: the one most seats name, once enough name it; the board as rows with this player\'s own', () => {
  const lv = { seed: 7, levelHash: 'aa', candles: [[1, 2, 3, 4, 5]] }, other = { ...lv, seed: 8 };
  assert.equal(agreedLevel([{ level: lv }, { level: lv }, { level: other }, null], 2).level.seed, 7);
  assert.match(agreedLevel([{ level: lv }, { level: other }, null], 2).why, /only 1 of the round's nodes/);
  assert.match(agreedLevel([null, {}], 1).why, /holds the day's level/);
  const players = Array.from({ length: 14 }, (_, i) => ({ rank: i + 1, player: (i === 12 ? 'ab' : 'c' + i).padEnd(64, '0'), score: 1000 - i, outcome: 'FAILED' }));
  const r = boardRows({ boards: { players, automated: [] } }, 'ab'.padEnd(64, '0'));
  assert.equal(r.rows.length, 10); assert.equal(r.own.rank, 13); assert.equal(r.own.me, true);
});

// kanban #4601: a day round's entry proof - the session key's signature, then the round key's
const dayProof = (e, session, sk) => { const id = entryId(e), o = new Uint8Array(128);
  o.set(ed25519.sign(entryProofDigest(id), session), 0); o.set(schnorr.sign(dayEntryPlayerDigest(id), sk), 64); return o; };
// ------------------------------------------------------------ the wire, taken by a day round's seat
test('#3991 the hosted client\'s batches and marks are the devnet player\'s bytes; a day round\'s seat takes them and replays the run to the core\'s result', async () => {
  const clock = { now: Number(DAY0 + 700000n) };
  const r = new Round(openStore(), () => clock.now, { plugins: [oprRegistration(OPR_TEST_MANIFEST)] });
  const c = dayContract(), rid = r.open(c);
  r.dayGate = () => ({ ok: true });
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const join = ticksGone(DAY0, BigInt(clock.now)) + 60;
  const roundSk = schnorr.utils.randomSecretKey();   // kanban #4601: the round key signs the entry proof's tail
  const e = { roundId: rid, playerPubkey: schnorr.getPublicKey(roundSk), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: join,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 0 };
  r.enter(e, { proof: dayProof(e, session, roundSk) });
  const eid = entryId(e);
  // THE ENTRY AS THE CLIENT READS IT (measured on dn3991): the games' frozen client library refuses a day round's entry (its attempt marker), so
  // the game script carries the tree's decoder - which reads it back to the same id
  { const lib = require3991(ROOT + 'tools/hosted-games/lib/arena-client.js');
    assert.throws(() => lib.decodeEntryContract(encodeEntryContract(e)), /neither its federation/);
    assert.equal(toHex(entryId(decodeEntryContract(encodeEntryContract(e)))), toHex(eid));
    // kanban #5160: the import names decodeEntryContract and entryId among whatever else it takes from contracts.js (runTicksForEntry since #4546)
    const imp = readFileSync(ROOT + 'packages/orange-pill-run/client/src/hosted-run.js', 'utf8').match(/^import \{([^}]*)\} from "\.\.\/\.\.\/\.\.\/arena-protocol\/src\/contracts\.js";$/m);
    assert.ok(imp, 'the hosted client imports from the protocol package\'s contracts.js');
    const names = imp[1].split(',').map((x) => x.trim());
    for (const n of ['decodeEntryContract', 'entryId']) assert.ok(names.includes(n), `the hosted client takes ${n} from contracts.js, not a copy`); }
  // the level the seats hold, the seed the core derives
  const candles = DAY.candles, seed = CORE.levelSeed(candles, toHex(rid)).seed;
  setDayLevelSource((contract, core) => ({ candles, seed: sandboxFor(core).call('levelSeed', { candles, roundId: toHex(rid), config: {} }).seed }));
  try {
    // THE RUN: the core's scripted player's presses, stepped as the hosted client steps them, cut as it cuts them
    const L = sim.buildLevel(candles, seed, 'opr-6'), cfg = { ...sim.BOT_CONFIGS[0] }, { log } = sim.recordLog(L, (w) => sim.botInput(w, cfg));
    const st = CORE.start(0, { version: 'opr-6' }, { runTicks: 10800, level: { candles, seed } });
    const asyncSign = async (m) => ed25519.sign(m, session), syncSign = (m) => ed25519.sign(m, session);
    let prev = GENESIS, prevMark = NO_PREVIOUS, from = 0, steps = 0, over = false, receipts = 0, marks = 0;
    const tape = [];
    while (!over) {
      const j = log.presses.some(([d, u]) => d <= steps && steps < u) ? 1 : 0;
      tape.push(j); CORE.step(st, [j, 0, 0, 0, 0]); steps++;
      over = st.W.done || st.ticks >= st.length;
      if (steps === batchEnd(from) || over) {
        const mark = marksAt(steps, steps, over), stateHash = mark ? CORE.stateHash(st) : null;
        const got = await batchMessages({ roundId: rid, entryId: eid, joinTick: join, from, to: steps, ticks: tape.slice(from, steps), prev, prevMark, stateHash, sessionPubkey: pub, sign: asyncSign });
        // the same bytes as the devnet's player (play-day) makes with a synchronous key
        const ref = { roundId: rid, entryId: eid, previousHash: prev, firstTick: join + from, ticks: tape.slice(from, steps).map((x) => [x, 0, 0, 0, 0]), liquidations: [], loads: [] };
        assert.deepEqual(got.msgs[0], signedBatchOf(ref, syncSign), `batch ${from}..${steps}`);
        if (mark) {
          const m = { roundId: rid, entryId: eid, tick: join + steps, stateHash: Uint8Array.from(Buffer.from(stateHash, 'hex')), inputChainHash: got.prev, previousHash: prevMark, sessionPubkey: pub };
          assert.deepEqual(got.msgs[1], joinSigned(encodeCheckpoint(m), syncSign(checkpointId(m))), `mark at ${steps}`);
        }
        // the seat, at the time the batch's last tick fell due
        clock.now = Number(DAY0 + msForTicks(BigInt(join + steps - 1)).ms) + LAG_MS;
        const { body, signature } = splitSignedBatch(got.msgs[0]);
        r.batch(body, signature);
        if (mark) { const rc = r.checkpoint(got.msgs[1]); marks++; if (rc) receipts++; }
        prev = got.prev; prevMark = got.prevMark; from = steps;
      }
    }
    assert.ok(marks >= 1 && receipts === marks, `every mark receipted (${receipts} of ${marks})`);
    const local = CORE.result(st);
    const found = pluginForRound(c, r.plugins);
    assert.equal(found.ok, true, found.why);
    const got = replay(readTranscript(r.db, rid, eid), e, { core: { ...found.core, config: found.config, runTicks: found.runTicks, ownClock: true, level: { candles, seed } }, seedWord: 0 });
    assert.equal(got.ok, true, got.why);
    assert.deepEqual([got.outcome, got.score], [local.outcome, local.score], 'the seat\'s replay is the run the player saw');
    assert.equal(got.ticks ?? steps, steps);
  } finally { setDayLevelSource(null); }
});

// ------------------------------------------------------------ the script in a page with nothing around it
test('#3991 the game script loads in a page and says why it does not play without the client library', () => {
  const said = {};
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; if (k === 'textContent') said[id] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: el('body') };
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame() {}, setTimeout, clearTimeout, console, location: { host: 'x', pathname: '/play/x', hash: '' }, localStorage: null, sessionStorage: null, Promise };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(join(ROOT, OPR_SCRIPT), 'utf8'), W);
  assert.equal(typeof W.ARENA_OPR_HOSTED.cutsOf, 'function');
  assert.equal(JSON.stringify(W.ARENA_OPR_HOSTED.cutsOf(61)), "[[0,60],[60,61]]");
  assert.match(String(said.say), /^Not played: this page lacks the client library/);
});

// ------------------------------------------------------------ the script's own flow, in a page, up to the run's start (measured on dn3991: two
// faults the unit tests above could not see - the frozen library's entry decoder, a name read before its line - each stopped the client)
test('#3991 the game script reads the entry and the level from the seats and waits for its join tick', async () => {
  const contract = dayContract(), rid = toHex(roundId(contract));
  const session = ed25519.utils.randomSecretKey(), pub = ed25519.getPublicKey(session);
  const e = { roundId: fromHex(rid), playerPubkey: b32(0x51), sessionPubkey: pub, stakeCommitment: b32(7), stakeMsat: 0n, feeMsat: 0n, donationMsat: 0n, joinTick: 2 ** 30,
    worldSecret: b32(0), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(0), outIdx: 0n },
    feeLockOutpoint: { txid: b32(0), outIdx: 0n }, claimKeyAttestationRef: b32(0), copiedRunRule: COPIED_RUN_RULE_HASH_40, attempt: 1 };
  const eid = toHex(entryId(e)), candles = DAY.candles, seed = CORE.levelSeed(candles, rid).seed;
  const cents = candles.map(([t, ...p]) => [t, ...p.map((c) => Math.round(c * 100))]);
  const board = { day: { start: '2026-12-01T00:00:00.000Z', end: '2026-12-02T00:00:00.000Z', attempts: 5, runTicks: 10800 }, level: { seed, levelHash: 'ab', candles: cents }, runs: [], boards: { players: [], automated: [] } };
  const seats = ['http://s1', 'http://s2', 'http://s3', 'http://s4', 'http://s5'];
  const steps = [], said = {};
  const el = (id) => new Proxy({ id, hidden: false, textContent: '', className: '', style: {}, dataset: {}, childElementCount: 0 },
    { get: (o, k) => (k in o ? o[k] : k === 'getContext' ? () => new Proxy({}, { get: () => () => ({ addColorStop() {} }) }) : typeof k === 'string' ? () => el(id + '.' + k) : undefined),
      set: (o, k, v) => { o[k] = v; if (k === 'textContent') said[id] = v; return true; } });
  const els = new Map(), doc = { getElementById: (id) => { if (!els.has(id)) els.set(id, el(id)); return els.get(id); }, createElement: () => el('new'), addEventListener() {}, documentElement: {}, body: el('body') };
  const lib = require3991(ROOT + 'tools/hosted-games/lib/arena-client.js');
  const fetchStub = async (u) => { const s = String(u);
    if (s.includes('/entry?id=')) return new Response(encodeEntryContract(e));
    if (s.includes('/day-board?round=')) return new Response(JSON.stringify(board));
    return new Response('no', { status: 404 }); };
  const W = { document: doc, addEventListener() {}, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false }), devicePixelRatio: 1,
    requestAnimationFrame() {}, setTimeout, clearTimeout, console, fetch: fetchStub, Response, AbortSignal, TextEncoder, Uint8Array, Promise, Math, Date, JSON, BigInt,
    location: { host: 'x', pathname: '/play/' + rid, hash: '' }, localStorage: null, sessionStorage: null,
    ARENACLIENT: lib,
    ARENA_HOSTED: { ready: Promise.resolve(), handoff: { round: rid, entry: eid, hoster: 'aa'.repeat(32), rank: 1, committee: seats.map((s) => ({ node: 'aa'.repeat(32), endpoint: s })) },
      seats, round: { ...contract, startTimeMs: contract.startTimeMs, gameVerifySlots: 7 }, sessionPub: pub, sessionPubHex: toHex(pub), step: (s, x) => steps.push([s, x]), back() {} } };
  W.window = W; W.globalThis = W;
  runInNewContext(readFileSync(ROOT + OPR_SCRIPT, 'utf8'), W);
  for (let i = 0; i < 100 && !(W.ARENA_OPR_HOSTED.run || W.ARENA_OPR_HOSTED.stopped); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(W.ARENA_OPR_HOSTED.stopped, undefined, `stopped: ${W.ARENA_OPR_HOSTED.stopped}`);
  assert.equal(W.ARENA_OPR_HOSTED.run.seed, seed);
  assert.equal(W.ARENA_OPR_HOSTED.run.attempt, 1);
  assert.equal(W.ARENA_OPR_HOSTED.run.joinTick, 2 ** 30);
  assert.equal(W.ARENA_OPR_HOSTED.run.levelSeats, 5);
  assert.ok(steps.some(([s]) => s === 'level'));
  assert.match(String(said.say), /Your run starts in/);
});
