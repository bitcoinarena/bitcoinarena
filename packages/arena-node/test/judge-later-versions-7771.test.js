// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE VERSIONS PEOPLE PLAY, JUDGED BY A SEAT THAT DOES NOT HOST THEM (kanban #7771, #7773): every game played today is a later version with its
// earlier ones behind it, and a seat drawn to judge or to pay after a slash takes it, by GET /plugin, from a seat that hosts it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { pluginForRound, setDayLevelSource } from '../src/plugins.js';
import { replay } from '../src/replay.js';
import { sandboxFor } from '../src/core-sandbox.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { roundId, entryId, encodeEntryContract, encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { GAME as OPR1 } from '../../orange-pill-run/plugin/orange-pill-run-v1.js';
import { GAME as OPR2 } from '../../orange-pill-run/plugin/orange-pill-run-v2.js';
import { GAME as OPR3 } from '../../orange-pill-run/plugin/orange-pill-run-v3.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { CORE as TRUCK_CORE } from '../../nextblock/src/adapter.js';
import * as sim from '../../orange-pill-run/src/sim/index.js';
import { GAME as NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { dayContract } from '../../arena-protocol/test/day-round-3990.test.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { encodeSlashProof, encodeFraudProof, joinSlashEvidence } from '../../arena-protocol/src/slash.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { seriesId, seriesRound, seriesIndexAt, seriesTemplate, seriesPublicationOutput, seriesPublicationMessage } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { heldGame, releaseManifest } from '../../arena-protocol/src/game-registry.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { runId } from '../src/verdict.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';
import { testGame } from './plugins/sign.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, playFor, bedFrom, loaded, opts, LOSER, GENESIS_HASH } from './window-fixture.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const KEYS = [b32(4)];
const TRUCK = toHex(contractFor(KEYS).simCoreHash), TRUCK_CONFIG = toHex(contractFor(KEYS).configHash);
/** A replayed game of three versions, the first with no parent: the truck's core tree under a test developer's signature. */
const versions = [];
for (let version = 1; version <= 3; version++) versions.push(testGame({ name: 'later-versions', version, runTicksMax: 65535, minScore: 1,
  cores: new Map([[TRUCK, NEXTBLOCK.cores.get(TRUCK)]]), ...(version > 1 ? { parentManifestId: versions[version - 2].gameId } : {}) }));
const V3 = versions[2];

const day = JSON.parse(readFileSync(new URL('../../orange-pill-run/test/fixtures/prototype-day.json', import.meta.url), 'utf8'));
/** The day's level as a seat reads it: the attested candles, the seed derived by the core in its sandbox. */
const dayLevel = (contract, core) => ({ candles: day.candles, seed: sandboxFor(core).call('levelSeed', { candles: day.candles, roundId: toHex(roundId(contract)), config: {} }).seed });

/** One run under one seat's core: its words replayed, its marks taken from that core's own states, its transcript built from both. */
function played(games, contract, entry, wordsOf, ticks, loads) {
  const found = pluginForRound(contract, games);
  assert.equal(found.ok, true, found.why);
  const core = { ...found.core, config: found.config, runTicks: found.runTicks }, rid = roundId(contract), j = entry.joinTick;
  const seedWord = seedWordForEntry(entry, b32(0x5e));
  const input = { ticks: Array.from({ length: ticks }, (_, i) => ({ tick: j + i, words: wordsOf(i) })), liquidations: [], loads, samples: [], tapes: [] };
  const hashTicks = [1, 2, 3, 4].map((n) => j + Math.floor((ticks * n) / 4));
  const run = replay(input, entry, { core, seedWord, hashTicks });
  assert.equal(run.ok, true, run.why);
  const batches = [], marks = [];
  let previousHash = GENESIS_HASH, at = j;
  for (const h of run.hashes) {
    while (at < h.tick) {
      const n = Math.min(500, h.tick - at), batch = { roundId: rid, entryId: b32(0xe1), previousHash, firstTick: at, ticks: Array.from({ length: n }, (_, i) => wordsOf(at - j + i)), liquidations: [], loads: loads.filter(([t]) => t >= at && t < at + n) };
      batches.push(batch); previousHash = batchId(batch); at += n;
    }
    marks.push(joinSigned(encodeCheckpoint({ roundId: rid, entryId: b32(0xe1), tick: h.tick, stateHash: fromHex(h.stateHash), inputChainHash: previousHash, previousHash: b32(0), sessionPubkey: b32(6) }), new Uint8Array(64)));
  }
  const transcriptHash = toHex(transcriptHashFor(decodeTranscript(encodeTranscript({ roundId: rid, entryId: b32(0xe1), batches, marks })), contract.protocolVersion));
  // the tick the run ends at, as this seat's replay names it when it is handed one tick more than any run has
  const over = Array.from({ length: found.runTicks + 1 }, (_, i) => ({ tick: j + i, words: [0, 0, 0, 0, 0] }));
  const long = replay({ ...input, ticks: over }, entry, { core, seedWord });
  assert.equal(long.ok, false);
  const end = /run ends at tick (\d+)/.exec(long.why);
  assert.ok(end, long.why);
  return { of: core, got: { outcome: run.outcome, score: run.score, ticks: run.ticks, heat: run.heat, bot: run.bot ?? null, stateHash: run.stateHash, transcriptHash, endTick: Number(end[1]) } };
}

/** A seat that hosts `plugins`, one that hosts nothing and asks it, and the game each of them judges with. */
async function twoSeats(plugins, gameId, body) {
  const a = await serve(openStore(), { plugins, port: 0 });
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: mkdtempSync(join(tmpdir(), 'later-7771-')), peers: [`http://127.0.0.1:${a.port}`] });
  try {
    const hosted = await a.judge.gameOf({ gameId }), fetched = await b.judge.gameOf({ gameId });
    assert.ok(hosted && hosted.get(toHex(gameId)), 'hosted');
    assert.ok(fetched && fetched.get(toHex(gameId)), 'fetched');
    assert.notEqual(hosted.get(toHex(gameId)), fetched.get(toHex(gameId)), 'two registrations, not one');
    await body(hosted, fetched);
  } finally { await b.close(); await a.close(); }
}
const told = (name, x) => console.log(`  MEASURED ${name}: ${JSON.stringify({ ...x.got, coreRunTicks: x.of.runTicks, config: x.of.config })}`);

test('#7771 a full run of a game\'s version 3 is the same run under a hosted core and under a fetched one', async () => {
  await twoSeats(versions, V3.gameId, async (hosted, fetched) => {
    const contract = { blockTicks: 9000, ...contractFor(KEYS), gameId: V3.gameId };
    const entry = { playerPubkey: LOSER.key, worldSecret: LOSER.worldSecret, joinTick: 0 };
    const { words } = playFor({ ...LOSER, ticks: contract.blockTicks }), run = (g) => played(g, contract, entry, words, contract.blockTicks, bedFrom(0));
    const h = run(hosted), f = run(fetched);
    told('version 3 hosted ', h); told('version 3 fetched', f);
    assert.deepEqual(f.got, h.got);
  });
});

test('#7771 a full day run of Orange Pill Run\'s newest version is the same run under a hosted core and under a fetched one', async () => {
  try {
    await twoSeats([OPR1, OPR2, OPR3], OPR3.gameId, async (hosted, fetched) => {
      setDayLevelSource(dayLevel);   // after serve(), which sets its own source: no certificate is held here
      const contract = dayContract({ manifest: OPR3.manifest }), found = pluginForRound(contract, hosted);
      assert.equal(found.ok, true, found.why);
      const L = sim.buildLevel(day.candles, found.core.level.seed, 'opr-6'), cfg = { ...sim.BOT_CONFIGS[0] }, { log } = sim.recordLog(L, (w) => sim.botInput(w, cfg));
      const page = sim.runLog(L, log, { maxSteps: sim.MAX_STEPS });
      const words = (t) => [log.presses.some(([d, u]) => d <= t && t < u) ? 1 : 0, 0, 0, 0, 0];
      const entry = { playerPubkey: b32(5), worldSecret: b32(0), joinTick: 50000 }, run = (g) => played(g, contract, entry, words, page.steps, []);
      const h = run(hosted), f = run(fetched);
      told('Orange Pill Run hosted ', h); told('Orange Pill Run fetched', f);
      assert.equal(h.got.score, page.total, 'the run the page played');
      assert.deepEqual(f.got, h.got);
    });
  } finally { setDayLevelSource(null); }
});

// A ROUND OF A LATER VERSION, JUDGED AND PAID. Its 24 bonded seats' census names one address, a door in front of a REAL seat that hosts every version:
// GET /plugin is that seat's own answer, passed on unread; the round's line and how it settled (GET /audit-run) are the round's own records.
const SECRETS = Array.from({ length: 24 }, (_, i) => b32(i + 1)), SEATS = SECRETS.map((k) => schnorr.getPublicKey(k)), CREATOR = b32(0x5c);
const key32 = (n) => schnorr.getPublicKey(b32(n)), hexId = (g) => toHex(g.gameId);
const signedResult = (r, secret) => joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secret));

async function world(plugins, game, draftOver) {
  const source = await serve(openStore(), { plugins, port: 0 });
  const slot = bondedChainSlot(), seats = [], fetched = [], rows = new Map();
  let line = null, sidHex = null;
  const door = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), json = (x) => res.end(JSON.stringify(x));
    if (url.pathname === '/plugin') {
      fetched.push(url.searchParams.get('game'));
      const r = await fetch(`http://127.0.0.1:${source.port}${url.pathname}${url.search}`), body = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }); return res.end(body);
    }
    if (url.pathname === '/series-template' && url.searchParams.get('id') === sidHex) return res.end(line);
    if (url.pathname === '/audit-run' && rows.has(url.searchParams.get('round'))) return json({ round: url.searchParams.get('round'), entries: rows.get(url.searchParams.get('round')) });
    res.writeHead(404); return res.end();
  });
  await new Promise((r) => door.listen(0, '127.0.0.1', r));
  const at = `127.0.0.1:${door.address().port}`;
  const close = async () => { for (const d of seats) await d.close(); await source.close(); door.closeAllConnections(); await new Promise((r) => door.close(r)); };
  try {
    const draft = { ...contractFor(SEATS), gameId: game.gameId, protocolVersion: 41, gameVerifySlots: 7, settlementSlots: 7, creatorPubkey: schnorr.getPublicKey(CREATOR), ...draftOver };
    const timed = seriesTemplate(draft, seriesIndexAt(draft.networkId, 1790700000000));
    const bonded = bondedChainFor(SEATS, timed, slot, { hostedGames: [game.gameId], protocolVersions: Array.from({ length: 41 }, (_, i) => i + 1), signers: SECRETS, endpoints: SEATS.map(() => `ws://${at}`) });
    const template = { ...timed, censusRoot: bonded.censusRoot }, sid = seriesId(template);
    const publication = serializeSpend({ inputs: [{ txid: b32(0xc1), vout: 0, sequence: 0xffffffff }], outputs: [seriesPublicationOutput(sid)], witnesses: [[new Uint8Array(64)]] });
    slot.extra = { [timed.censusHeight - 18]: [publication] };
    slot.views.clear();
    line = seriesLineOf(template, encodeRoundContract); sidHex = toHex(sid);
    const pubTxid = parseTransaction(publication).txid, pubSig = schnorr.sign(seriesPublicationMessage(sid, pubTxid), CREATOR);
    /** A seat of its own store hosting `hosts`. Every seat of this process reads one register of manifests: what the others hold is let go, so a seat has only what it hosts or fetches. */
    const seat = async (hosts) => {
      const d = await serve(openStore(':memory:'), { plugins: hosts, port: 0, ...opts, pluginsDir: mkdtempSync(join(tmpdir(), 'later-7771-seat-')), peers: [`http://${at}`],
        stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor });
      seats.push(d);
      d.round.putSeriesPublicationSig(sid, toHex(pubTxid), pubSig);
      // where the round's seats are, as each announces it
      for (const s of SECRETS) {
        const said = signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(s)), endpoint: `http://${at}`, atMs: Date.now() }, (m) => schnorr.sign(m, s));
        const r = await fetch(`http://127.0.0.1:${d.port}/address-announcement`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(said) });
        assert.equal(r.status, 200, await r.text());
      }
      for (const g of plugins) if (!hosts.some((h) => hexId(h) === hexId(g))) releaseManifest(hexId(g));
      return d;
    };
    const c = seriesRound(template, 1), rid = roundId(c);
    const first = await seat([]), chosen = first.roster.committeeFor(rid, 'game', { posted: c }), census = first.roster.censusFor(rid, null, { posted: c });
    assert.equal(chosen.ok, true, chosen.why); assert.equal(census.ok, true, census.why);
    const drawn = chosen.committee.map((x) => toHex(x.pubkey || x)), signers = SECRETS.filter((_, i) => drawn.includes(toHex(SEATS[i])));
    assert.equal(signers.length, 7);
    const bondOf = (secret) => census.entries.find((e) => toHex(e.pubkey) === toHex(schnorr.getPublicKey(secret)));
    return { c, rid, seat, signers, bondOf, fetched, rows, beacon: slot.randomnessFor({ contract: c }).hash, close };
  } catch (e) { await close(); throw e; }
}
const entryOf = (w, n, over = {}) => ({ roundId: w.rid, playerPubkey: key32(n), sessionPubkey: b32(6), stakeCommitment: b32(n), stakeMsat: w.c.stakeMsat, feeMsat: w.c.stakeMsat ? entryFeeMsat(w.c.stakeMsat) : 0n, donationMsat: 0n,
  joinTick: 0, worldSecret: b32(0x5e), vssSharesRef: b32(0), stakePoint: new Uint8Array(33), feePreimage: b32(0), stakeLockOutpoint: { txid: b32(n), outIdx: 0n }, feeLockOutpoint: { txid: b32(n), outIdx: 1n },
  claimKeyAttestationRef: b32(0), ...over });

/** The run of one player as its seat holds it: `entry` signed on, `input` and the state at its end by the game's own core, its receipt by `accused`; `result` what the core says it is. */
async function proofs(w, { entry, session, input, state, result, lie }) {
  const [accused] = w.signers, nodePubkey = schnorr.getPublicKey(accused), eid = entryId(entry), bond = w.bondOf(accused);
  const lastTick = input.firstTick + input.ticks.length;
  const mark = { roundId: w.rid, entryId: eid, tick: lastTick, stateHash: state, inputChainHash: batchId(input), previousHash: NO_PREVIOUS, sessionPubkey: entry.sessionPubkey };
  const receipt = { checkpointId: checkpointId(mark), receivedAtMs: w.c.startTimeMs + BigInt(Math.ceil(lastTick * 1000 / 60)), nodePubkey };
  const receipts = joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), accused));
  const transcript = encodeTranscript({ roundId: w.rid, entryId: eid, batches: [input], marks: [joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session))] });
  const transcriptHash = transcriptHashFor(decodeTranscript(transcript), w.c.protocolVersion);
  const told = (r) => ({ roundId: w.rid, playerPubkey: entry.playerPubkey, outcome: r.outcome, score: r.score, transcriptHash, simCoreHash: w.c.simCoreHash, nodePubkey });
  // the objection names `signed`, the result the accused signed, and claims another
  const against = async (signed, claimed) => {
    const { bundle } = await buildObjectionBundle({ base: '', roundId: w.rid, entryId: eid, signedRunId: runId(signed), playerPubkey: entry.playerPubkey, claimed, transcript, receipts, protocolVersion: w.c.protocolVersion });
    return encodeFraudProof({ contract: encodeRoundContract(w.c), entry: encodeEntryContract(entry), bundle, evidence: joinSlashEvidence(encodeSlashProof({ roundId: w.rid, playerPubkey: entry.playerPubkey, nodePubkey, transcriptHash,
      signedResultId: resultId(signed), bondTxid: bond.txid, bondVout: bond.vout }), signedResult(signed, accused)) });
  };
  return { lied: told(lie), yes: await against(told(lie), result), no: await against(told(result), lie) };
}

/** A round of version 3 whose signers settled on a false win of Z's: A won as well, B lost and D won by little. */
async function versionThreeWorld() {
  const w = await world(versions, V3, {});
  try {
    const session = ed25519.utils.randomSecretKey(), who = { ...LOSER, key: key32(0x77) }, { words, worldSecret } = playFor(who, w.beacon);
    const Z = entryOf(w, 0x77, { sessionPubkey: ed25519.getPublicKey(session), worldSecret });
    const input = { roundId: w.rid, entryId: entryId(Z), previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: who.ticks }, (_, i) => words(i)), liquidations: [], loads: bedFrom(0) };
    const run = loaded(init(seedWordForEntry(Z, w.beacon)));
    for (let i = 0; i < who.ticks; i++) step(run, ...words(i));
    const r = TRUCK_CORE.result(run), result = { outcome: r.outcome || 'FAILED', score: r.score || 0 };
    const p = await proofs(w, { entry: Z, session, input, state: fromHex(stateHash(run)), result, lie: { outcome: 'DELIVERED', score: 90000 } });
    const settled = (entry, shape) => {
      const results = w.signers.map((s) => ({ ...shape, nodePubkey: schnorr.getPublicKey(s) }));
      return { id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), results: results.map((x, i) => toHex(signedResult(x, w.signers[i]))), reruns: [],
        finals: w.signers.map((s) => toHex(signFinalSig({ roundId: w.rid, entryId: entryId(entry), runId: runId(results[0]), signerPubkey: schnorr.getPublicKey(s), signedAtMs: BigInt(windowsOf(w.c).finalAfterMs) + 1000n }, (m) => schnorr.sign(m, s)))) };
    };
    const other = (n, outcome, score) => { const e = entryOf(w, n); return settled(e, { ...p.lied, playerPubkey: e.playerPubkey, transcriptHash: b32(n), outcome, score }); };
    w.rows.set(toHex(w.rid), [settled(Z, p.lied), other(0x11, 'DELIVERED', 80000), other(0x22, 'FAILED', 0), other(0x33, 'DELIVERED', 5)]);
    return { ...w, ...p, result };
  } catch (e) { await w.close(); throw e; }
}
/** What a seat says of the round's two proofs and of what the slash owes, and the packages it asked for. */
async function judged(w, hosts) {
  const from = w.fetched.length, d = await w.seat(hosts), id = toHex(w.c.gameId);
  const heldBefore = !!heldGame(id);
  const yes = await d.judge.proofBytes(w.yes), no = await d.judge.proofBytes(w.no);
  assert.equal(yes.verdict, true, yes.why);
  assert.equal(no.verdict, false, no.why);
  assert.match(no.why, /replay does not contradict/, 'false by the replay, for no other reason');
  const got = await d.judge.lossesFor({ contract: w.c, rid: w.rid, held: yes.held });
  assert.equal(got.ok, true, got.why);
  const { games } = await (await fetch(`http://127.0.0.1:${d.port}/games`)).json();
  return { heldBefore, hosts: games.length, fetched: w.fetched.slice(from), replayed: yes.held.replayed, beacon: toHex(w.beacon).slice(0, 8), losses: [...got.losses].map(([k, v]) => [k, String(v)]).sort(), entryIds: [...got.entryIds].map(([k, v]) => [k, toHex(v)]).sort() };
}
const shown = (name, x) => console.log(`  MEASURED ${name}: ${JSON.stringify({ ...x, fetched: x.fetched.length, losses: x.losses.map(([k, v]) => [k.slice(0, 8), v]), entryIds: undefined })}`);

test('#7771 a round of version 3: a seat that hosts nothing of the game judges a replay proof true and a false one false, and reads a hosting seat\'s losses', async () => {
  const w = await versionThreeWorld();
  try {
    const none = await judged(w, []); shown('hosts nothing', none);
    assert.equal(none.heldBefore, false, 'no manifest of version 3 at hand: the seat has to fetch it');
    assert.equal(none.hosts, 0, 'the judged game is hosted');
    assert.ok(none.fetched.length && none.fetched.every((g) => g === hexId(V3)), 'version 3 fetched, and nothing else');
    const all = await judged(w, versions); shown('hosts versions 1 to 3', all);
    assert.equal(all.fetched.length, 0, 'a seat that hosts the game asks nobody for it');
    assert.ok(none.losses.length && none.losses.some(([, v]) => BigInt(v) > 0n), 'the slash owes somebody');
    assert.deepEqual([none.losses, none.entryIds, none.replayed], [all.losses, all.entryIds, all.replayed]);
  } finally { await w.close(); }
});

test('#7771 a round of version 3: a seat that hosts only version 2 judges and reads the losses as a seat that hosts version 3, which fetches nothing', async () => {
  const w = await versionThreeWorld();
  try {
    // version 1 is its signed ancestor, as an installed update carries it: a seat hosts no version whose parent it does not hold
    const older = await judged(w, [{ ...versions[1], ancestors: [versions[0].manifest] }]); shown('hosts version 2 alone', older);
    assert.equal(older.heldBefore, false, 'no manifest of version 3 at hand');
    assert.equal(older.hosts, 1, 'version 2 hosted, version 3 not');
    assert.ok(older.fetched.length && older.fetched.every((g) => g === hexId(V3)), 'version 3 fetched, and nothing else');
    const all = await judged(w, versions); shown('hosts versions 1 to 3', all);
    assert.equal(all.hosts, 3);
    assert.deepEqual(all.fetched, [], 'the seat that hosts version 3 asked for a package');
    assert.ok(older.losses.some(([, v]) => BigInt(v) > 0n), 'the slash owes somebody');
    assert.deepEqual([older.losses, older.entryIds, older.replayed], [all.losses, all.entryIds, all.replayed]);
  } finally { await w.close(); }
});
