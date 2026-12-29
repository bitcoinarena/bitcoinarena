// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1326 (§5A.3B RULED 2026-11-07, #1303): "A holder judges a proof whether or not it hosts the game: it fetches the core by the proof's
// sim_wasm_hash and replays in its sandbox". A seat that hosts no game takes the package from a seat that lists it, checks it as an install
// is checked, and keeps it apart: the game is never hosted there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { schnorr } from '@noble/curves/secp256k1.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { ROCK_PAPER_SCISSORS } from '../../rock-paper-scissors/plugin/rock-paper-scissors.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { gameIdOf } from '../../arena-protocol/src/manifest.js';
import { packageOf } from '../src/plugin-package.js';
import { createProofJudge } from '../src/proof-judge.js';
import { createSlashEscrow } from '../src/slash-escrow-run.js';
import { createSlashStarter } from '../src/slash-start-run.js';
import { gatherCensusSignature } from '../src/census-sign.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { encodeCensusKeyRecord } from '../../arena-protocol/src/census-key.js';
import { buildSlashStart, slashStartDigest } from '../../arena-protocol/src/slash-start.js';
import { signSlashPresig, slashPresigDigest } from '../../arena-protocol/src/slash-presig.js';
import { slashEscrowOutput } from '../../arena-protocol/src/slash-release.js';
import { holdManifest, heldGame, releaseManifest } from '../../arena-protocol/src/game-registry.js';
import { LEGACY_GAME_FACTS } from '../../arena-protocol/src/legacy-game-facts.js';
import { encodeEntryContract, encodeRoundContract, entryId, roundId } from '../../arena-protocol/src/contracts.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { seriesId, seriesRound, seriesIndexAt, seriesTemplate, seriesPublicationOutput, seriesPublicationMessage } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { serializeSpend } from '../../arena-protocol/src/bond-spend.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { encodeAuditSlashProof, encodeFraudProof, encodeSlashProof, joinAuditSlashEvidence, joinDoubleSlashEvidence, orderedResultIds } from '../../arena-protocol/src/slash.js';
import { NAMED_ROW_OFF_TABLE, NAMED_ROW_PAYEE, joinNamedClaimEvidence, namedClaimProofBody } from '../../arena-protocol/src/named-claim-proof.js';
import { encodeSettlementTable, settlementTableId } from '../../arena-protocol/src/settlement-ack.js';
import { AUDIT_PROOF_BYTES, encodeAudit } from '../../arena-protocol/src/auditor.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { testHeadToHeadGame } from './plugins/sign.js';
import { bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { contractFor, opts } from './window-fixture.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { tweakPoint } from '../src/curve.js';
import { BOND_TEMPLATE_V3, holdOutputKey } from '../../arena-protocol/src/bond-script.js';
import { holdClocksOf } from '../../arena-protocol/src/slash-presig.js';
import { arbitrationCommitment } from '../../arena-protocol/src/arbitration-tx.js';
import { fraudProofHash } from '../../arena-protocol/src/slash.js';

test('#1326 a seat that hosts no game fetches it to judge with, checked, and does not host it', async (t) => {
  const a = await serve(openStore(), { plugins: [ROCK_PAPER_SCISSORS], port: 0 });
  const A = `http://127.0.0.1:${a.port}`;
  const dir = mkdtempSync(join(tmpdir(), 'arena-plugins-1326-'));
  const b = await serve(openStore(), { plugins: [], port: 0, pluginsDir: dir, peers: [A] });
  try {
    const B = `http://127.0.0.1:${b.port}`;
    const gameId = gameIdOf(ROCK_PAPER_SCISSORS.manifest);
    // the package's trial has 1.5 s of Date.now for all its core threads, which a busy runner misses with a good package (kanban #7716):
    // while the seat takes the package its clock runs at a twentieth of the pace
    const now = Date.now, from = now();
    const slowed = t.mock.method(Date, 'now', () => from + Math.floor((now() - from) / 20));
    const games = await b.judge.gameOf({ gameId });
    slowed.mock.restore();
    const entry = games && games.get(toHex(gameId));
    const hostedAtB = (await (await fetch(`${B}/games`)).json()).games.length;
    const got = { fetched: !!entry, coreHashes: entry ? entry.manifest.cores.map((c) => toHex(c.hash).slice(0, 16)) : [], hostedAtB, judgeHeld: b.judge.held().length,
      keptApart: existsSync(join(`${dir}-judge`, toHex(gameId))), notInPlugins: !existsSync(join(dir, toHex(gameId))) };
    console.log('  MEASURED #1326 no-host fetch:', JSON.stringify(got));
    assert.equal(got.fetched, true);
    assert.deepEqual(got.coreHashes, ROCK_PAPER_SCISSORS.manifest.cores.map((c) => toHex(c.hash).slice(0, 16)));
    assert.equal(hostedAtB, 0, 'the judged game is hosted');
    assert.equal(got.judgeHeld, 1);
    assert.equal(got.keptApart && got.notInPlugins, true);
    // a game no seat lists: nothing to judge with, asked again next time
    assert.equal(await b.judge.gameOf({ gameId: new Uint8Array(32).fill(0xee) }), null);
  } finally { await new Promise((r) => b.http.close(r)); await new Promise((r) => a.http.close(r)); }
});

// A TABLE GAME'S ROUND DRAWS ON ITS TABLE'S FIRST ROUND (known-game.js tableAnchorOf), which only the manifest says. A seat that does not host the
// game holds no manifest until it has fetched the package: it has to hold it before it draws the round's committee.
const b32 = (n) => new Uint8Array(32).fill(n), CREATOR = b32(0x5c);
const CORE = [...ROCK_PAPER_SCISSORS.cores][0][1];
const tableGame = (name) => testHeadToHeadGame({ name, core: CORE, requiredProtocolVersion: 40, roundFacts: { sharedWorld: [], seatsPerTable: 2 } });
const GAME = tableGame('judge-table'), OTHERS = Array.from({ length: 8 }, (_, i) => tableGame(`judge-table-other-${i}`)), GID = toHex(GAME.gameId);
const SECRETS = Array.from({ length: 24 }, (_, i) => b32(i + 1)), KEYS = SECRETS.map((k) => schnorr.getPublicKey(k));

/** A table series on a mined chain whose 24 bonded seats' census draws 7 and 7: the template, the chain, and a peer that hands the line and packages. */
async function tableWorld() {
  const slot = bondedChainSlot();
  const draft = { ...contractFor(KEYS, 1000n), gameId: GAME.gameId, protocolVersion: 41, simCoreHash: fromHex(CORE.hash), configHash: fromHex([...CORE.configs.keys()][0]),
    minScore: 2, gameVerifySlots: 7, settlementSlots: 7, creatorPubkey: schnorr.getPublicKey(CREATOR) };
  const timed = seriesTemplate(draft, seriesIndexAt(draft.networkId, 1790700000000));
  const bonded = bondedChainFor(KEYS, timed, slot, { hostedGames: [GAME.gameId], protocolVersions: Array.from({ length: 41 }, (_, i) => i + 1), signers: SECRETS });
  const template = { ...timed, censusRoot: bonded.censusRoot };
  const publication = serializeSpend({ inputs: [{ txid: b32(0xc1), vout: 0, sequence: 0xffffffff }],
    outputs: [seriesPublicationOutput(seriesId(template))], witnesses: [[new Uint8Array(64)]] });
  slot.extra = { [timed.censusHeight - 18]: [publication] };
  // the creator's proof for that publication (series.js, protocol 40 on): every seat here holds it, as one that took the series from the grid file
  const sid = seriesId(template), pubTxid = parseTransaction(publication).txid, pubSig = schnorr.sign(seriesPublicationMessage(sid, pubTxid), CREATOR);
  slot.views.clear();
  const games = new Map([GAME, ...OTHERS].map((g) => [toHex(g.gameId), g]));
  const asked = [];   // the games a package was asked for
  // the packages stand at three peers, the second and third hand them over a while later (kanban #7794); `asked` counts the first peer's asks
  const peers = [0, 1000, 5000].map((laterMs) => createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/plugin' && !laterMs) asked.push(url.searchParams.get('game'));
    if (url.pathname === '/series-template' && url.searchParams.get('id') === toHex(seriesId(template))) return res.end(seriesLineOf(template, encodeRoundContract));
    const g = url.pathname === '/plugin' ? games.get(url.searchParams.get('game')) : null;
    if (g) { if (laterMs) await delay(laterMs); return res.end(JSON.stringify(packageOf(g))); }
    res.writeHead(404); return res.end();
  }));
  for (const p of peers) await new Promise((r) => p.listen(0, '127.0.0.1', r));
  const seats = [];
  const seat = async (more = {}) => {
    const d = await serve(openStore(':memory:'), { plugins: [], port: 0, ...opts, pluginsDir: mkdtempSync(join(tmpdir(), 'arena-judge-table-')), peers: peers.map((p) => `http://127.0.0.1:${p.address().port}`),
      stakeLocks: slot.port, chainFor: slot.chainFor, randomnessFor: slot.randomnessFor, ...more });
    d.round.putSeriesPublicationSig(sid, toHex(pubTxid), pubSig);
    seats.push(d); return d;
  };
  const drawn = (d, c) => [...new Set(['game', 'settlement'].flatMap((role) => {
    const a = d.roster.committeeFor(roundId(c), role, { posted: c });
    assert.equal(a.ok, true, a.why);
    return (a.drawn || a.committee).map((x) => toHex(x.pubkey || x));
  }))].sort();
  /** The round's real committee, and the one drawn with no manifest: each from a seat of its own. */
  const draws = async (c) => {
    releaseManifest(GID); const without = drawn(await seat(), c);
    holdManifest(GAME.manifest); const real = drawn(await seat(), c);
    releaseManifest(GID);
    return { real, without };
  };
  /** An honest proof: a seat of the real committee signed two results of one entry. `left`: one the draw with no manifest does not name. */
  const proofAgainst = (c, keyHex) => {
    const i = KEYS.findIndex((k) => toHex(k) === keyHex), rid = roundId(c), bond = bondOf(i);
    const results = [900, 700].map((score) => ({ roundId: rid, playerPubkey: b32(0xa1), outcome: 'DELIVERED', score, transcriptHash: b32(0x21), simCoreHash: c.simCoreHash, nodePubkey: KEYS[i] }));
    const { named, other } = orderedResultIds(resultId(results[0]), resultId(results[1]));
    const [first, second] = toHex(resultId(results[0])) === toHex(named) ? results : [results[1], results[0]];
    const signed = (r) => joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[i]));
    return encodeFraudProof({ contract: encodeRoundContract(c), evidence: joinDoubleSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: b32(0xa1), nodePubkey: KEYS[i],
      transcriptHash: other, signedResultId: named, bondTxid: bond.txid, bondVout: bond.vout }), signed(first), signed(second)) });
  };
  let entries = null;
  const bondOf = (i) => entries.find((e) => toHex(e.pubkey) === toHex(KEYS[i]));
  const rounds = [1, 2].map((n) => seriesRound(template, n));
  { const census = (await seat()).roster.censusFor(roundId(rounds[0]), null, { posted: rounds[0] }); assert.equal(census.ok, true, census.why); entries = census.entries; }
  const close = async () => { for (const d of seats) await d.close(); for (const p of peers) await new Promise((r) => p.close(r)); releaseManifest(GID); };
  return { template, rounds, seat, drawn, draws, proofAgainst, bondOf, close, asked, games };
}
const honest = async (w, c) => {
  const { real, without } = await w.draws(c), left = real.filter((k) => !without.includes(k));
  console.log(`  MEASURED round ${c.roundIndex}: real committee ${real.length}, ${left.length} of it not in the draw with no manifest`);
  assert.ok(left.length >= 2, 'the two draws differ');
  return { real, left };
};

test('a table game not hosted here: an honest proof judged first is judged by the round\'s real committee', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { real, left } = await honest(w, c), judge = await w.seat();
    const v = await judge.judge.proofBytes(w.proofAgainst(c, left[0]));
    assert.equal(v.verdict, true, v.why);
    assert.deepEqual(w.drawn(judge, c), real);
    // judged twice in a row: the second proof of the same game, on the manifest it holds
    const again = await judge.judge.proofBytes(w.proofAgainst(c, left[1]));
    assert.equal(again.verdict, true, again.why);
    // and a seat that hosts the game judges it the same, its manifest left as it was
    // (a copy of the core that can be marked: a version-40 manifest's core runs under its rules, plugins.js)
    const hosted = { ...GAME, cores: new Map([[CORE.hash, { ...CORE }]]) };
    const host = await w.seat({ plugins: [hosted] }), held = heldGame(GID);
    const h = await host.judge.proofBytes(w.proofAgainst(c, left[0]));
    assert.equal(h.verdict, true, h.why);
    assert.equal(heldGame(GID), held);
  } finally { await w.close(); }
});

test('a table game judged, let go after 8 others and judged again: the same committee', async () => {
  const w = await tableWorld();
  try {
    const [one, two] = w.rounds, a = await honest(w, one), b = await honest(w, two), judge = await w.seat();
    // the package is here before the first proof, as after a replay judged earlier: what differs below is only that it is let go
    assert.ok(await judge.judge.gameOf(one), 'the package was fetched');
    const first = await judge.judge.proofBytes(w.proofAgainst(one, a.left[0]));
    assert.equal(first.verdict, true, first.why);
    for (const g of OTHERS) assert.ok(await judge.judge.gameOf({ gameId: g.gameId }));
    assert.equal(judge.judge.held().includes(GID), false);
    assert.equal(heldGame(GID), null, 'the manifest is let go');
    const v = await judge.judge.proofBytes(w.proofAgainst(two, b.left[0]));
    assert.equal(v.verdict, true, v.why);
    assert.deepEqual(w.drawn(judge, two), b.real);
  } finally { await w.close(); }
});

test('a committee drawn before the manifest was held is not the one the judge gets', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { real, left } = await honest(w, c), judge = await w.seat();
    assert.notDeepEqual(w.drawn(judge, c), real, 'drawn with no manifest, as a posted contract would have it drawn');
    const v = await judge.judge.proofBytes(w.proofAgainst(c, left[0]));
    assert.equal(v.verdict, true, v.why);
    assert.deepEqual(w.drawn(judge, c), real);
  } finally { await w.close(); }
});

test('a table game whose package no peer hands over: the judge cannot say yet, it never says false', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c);
    const judge = await w.seat({ peers: [] });
    // no peer for the package either: the series' line is read here
    const lone = await w.seat({ series: [w.template], peers: [] });
    for (const d of [judge, lone]) {
      const v = await d.judge.proofBytes(w.proofAgainst(c, left[0]));
      assert.equal(v.verdict, undefined, v.why);
    }
    assert.match((await lone.judge.proofBytes(w.proofAgainst(c, left[0]))).why, /manifest/);
  } finally { await w.close(); }
});

/** For a judge on fake deps: a proof about a series round of any game, signed by the first key. */
const LEGACY_TABLE = fromHex(Object.keys(LEGACY_GAME_FACTS).find((id) => LEGACY_GAME_FACTS[id].seatsPerTable));
const seriesProof = (gameId, roundIndex) => {
  const c = { ...seriesRound(seriesTemplate({ ...contractFor(KEYS, 1000n), protocolVersion: 41, gameId }, seriesIndexAt(contractFor(KEYS, 1000n).networkId, 1790700000000)), roundIndex) };
  const r = { roundId: roundId(c), playerPubkey: b32(0xa1), outcome: 'DELIVERED', score: 1, transcriptHash: b32(0x21), simCoreHash: c.simCoreHash, nodePubkey: KEYS[0] };
  const signed = joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), SECRETS[0]));
  return encodeFraudProof({ contract: encodeRoundContract(c), evidence: joinDoubleSlashEvidence(encodeSlashProof({ roundId: r.roundId, playerPubkey: r.playerPubkey, nodePubkey: KEYS[0],
    transcriptHash: resultId(r), signedResultId: resultId(r), bondTxid: b32(9), bondVout: 0 }), signed, signed) });
};

test('only a later series round of a game whose facts are unknown waits for the manifest', async () => {
  const slot = [];
  const judge = createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => ({ ok: false, why: 'stop here' }), censusOf: () => ({ ok: false }),
    manifestFetch: async (c) => { slot.push(toHex(c.gameId)); return null; } });
  assert.match((await judge(seriesProof(LEGACY_TABLE, 3))).why, /stop here/);
  assert.match((await judge(seriesProof(GAME.gameId, 0))).why, /stop here/);
  assert.deepEqual(slot, [], 'nothing fetched before the draw');
  const v = await judge(seriesProof(GAME.gameId, 3));
  assert.equal(v.verdict, undefined);
  assert.match(v.why, /manifest/);
  assert.deepEqual(slot, [toHex(GAME.gameId)]);
});

test('a proof whose manifest is still being asked for does not hold the queue: the one behind it is judged meanwhile', async () => {
  const events = [];
  let open; const gate = new Promise((r) => { open = r; });
  const judge = createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => { events.push('drawn'); return { ok: false, why: 'stop here' }; }, censusOf: () => ({ ok: false }),
    manifestFetch: async () => { events.push('asked'); await gate; return null; } });
  const bad = judge(seriesProof(GAME.gameId, 3)).then((v) => { events.push('bad'); return v; });
  const good = judge(seriesProof(LEGACY_TABLE, 3)).then((v) => { events.push('good'); return v; });
  for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r));
  events.push('released'); open();
  const [v, g] = await Promise.all([bad, good]);
  assert.deepEqual(events, ['asked', 'drawn', 'good', 'released', 'bad']);
  assert.match(g.why, /stop here/);
  assert.equal(v.verdict, undefined);
  assert.match(v.why, /manifest/);
});

// THE RELEASE DESK DRAWS A ROUND'S PANELS to rebuild the hold a start paid, before it asks the judge
const spend = (inputs, outputs) => serializeSpend({ inputs: inputs.map(([txid, vout]) => ({ txid, vout, sequence: 0xffffffff })), outputs, witnesses: inputs.map(() => [new Uint8Array(64)]) });

/** A release desk on the seat `d`, over one started hold for each of `cases` ([round's contract, accused key hex]), each paying that round's real panels. */
async function deskFor(w, d, cases, more = {}) {
  const clocks = holdClocksOf(cases[0][0].networkId), height = 1000, txs = new Map(), entries = [], logs = [], censusKey = KEYS[23];
  const keep = (raw) => { const id = toHex(Uint8Array.from(parseTransaction(raw).txid).reverse()); txs.set(id, raw); return id; };
  holdManifest(GAME.manifest);
  const panels = cases.map(([c]) => { const p = (more.panelsFrom || d).roster.slashPanelsFor(roundId(c), { posted: c }); assert.equal(p.ok, true, p.why); return p; });
  releaseManifest(GID);
  cases.forEach(([c, accused], n) => {
    const i = KEYS.findIndex((k) => toHex(k) === accused), bond = w.bondOf(i), proof = w.proofAgainst(c, accused);
    const advert = { ownerPubkey: b32(0x0e), censusKey, bondMaturityHeight: 9000, bondScriptTemplateVersion: BOND_TEMPLATE_V3 };
    const script = Uint8Array.of(0x51, 0x20, ...b32(0x74));
    const hold = holdOutputKey({ ownerKey: advert.ownerPubkey, censusKey, bondMaturity: advert.bondMaturityHeight, ...clocks, panelA: panels[n].panelA, panelB: panels[n].panelB }, { tweakPoint });
    assert.equal(hold.ok, true, hold.why);
    const coin = spend([[b32(0xd0 + n), 0]], [{ value: 700n, script }]); keep(coin);
    const start = spend([[b32(0xc0 + n), 0], [parseTransaction(coin).txid, 0]], [{ value: 100000n, script: hold.script }, arbitrationCommitment(fraudProofHash(proof), 100, new TextEncoder().encode('arena'))]);
    keep(start);
    entries.push({ pubkey: KEYS[i], txid: bond.txid, vout: bond.vout, bondSats: 100000n, script, advert, proof, hold: { txid: toHex(Uint8Array.from(parseTransaction(start).txid)), height } });
  });
  const judge = d.judge.proofBytes;
  const desk = createSlashRelease({ key: KEYS[0], secret: SECRETS[0], networkId: cases[0][0].networkId, clocks, db: d.round.db, tweakPoint,
    tipHeight: async () => height + clocks.fallbackBlocks - 1, entriesAtTip: async () => entries, rawTx: async (id) => txs.get(id) || null, unspent: async () => true,
    fetchProof: async (id) => entries.map((e) => e.proof).find((p) => toHex(fraudProofHash(p)) === toHex(id)) || null, judge,
    panelsOf: (c, rid) => d.roster.slashPanelsFor(rid, { posted: c }), lossesFor: async () => ({ ok: false, why: 'stop here' }), heldKey: () => ({}), urlOf: () => 'http://127.0.0.1:1',
    fetchFn: async () => ({ ok: false, status: 404, text: async () => '' }), send: async () => { throw new Error('nothing is sent here'); }, log: (l) => logs.push(l), ...more.run });
  return { desk, logs, start: (n) => toHex(fromHex(entries[n].hold.txid).reverse()) };
}

test('a release for a round of a table game not hosted here: the manifest is held before the panels are drawn', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), d = await w.seat();
    const { desk, logs, start } = await deskFor(w, d, [[c, left[0]]], { run: { handles: () => false } });
    const done = await desk.pass();
    assert.equal(logs.filter((l) => /cannot rebuild the hold/.test(l)).length, 0, logs.join('\n'));
    // judged true here, and left at the loss rules (none in this test): the pass got past the panels and the judge
    assert.deepEqual(done.filter((x) => x.start === start(0)).map((x) => x.dropped), [true], JSON.stringify(done) + logs.join('\n'));
  } finally { await w.close(); }
});

test('a release whose game manifest no seat hands over waits, says so once, and the other starts of the pass go on', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), first = seriesRound(w.template, 0);
    const host = await w.seat(), accused = w.drawn(host, first).find((k) => k !== left[0]);
    // the package is at no peer; the series' line is read here
    const d = await w.seat({ series: [w.template], peers: [] });
    const { desk, logs, start } = await deskFor(w, d, [[c, left[0]], [first, accused]], { panelsFrom: host, run: { handles: () => false } });
    const one = await desk.pass(), two = await desk.pass();
    assert.equal(logs.filter((l) => /could not fetch that round's game manifest/.test(l)).length, 1, logs.join('\n'));
    assert.equal(logs.filter((l) => /cannot rebuild the hold/.test(l)).length, 0, logs.join('\n'));
    assert.deepEqual(one.filter((x) => x.start === start(1)).map((x) => x.dropped), [true], JSON.stringify(one) + logs.join('\n'));
    assert.equal([...one, ...two].some((x) => x.start === start(0)), false);
  } finally { await w.close(); }
});

test('a fallback build draws the round\'s seats with the manifest held, also when it was let go after the judgement', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), d = await w.seat();
    const held = [];
    const { desk } = await deskFor(w, d, [[c, left[0]]], { run: {
      holdersOf: async () => { for (const g of OTHERS) assert.ok(await d.judge.gameOf({ gameId: g.gameId })); return [{ key: toHex(KEYS[1]), shares: 1 }]; },
      // every draw of the pass: the fallback build's, and the escrow desk's after it (kanban #7759)
      seatsOf: async () => { held.push(!!heldGame(GID)); throw new Error('stop here'); } } });
    await desk.pass();
    assert.ok(held.length >= 1, 'the seats were drawn');
    assert.deepEqual(held, held.map(() => true));
  } finally { await w.close(); }
});

test('a release for a hosted game takes no step of its own for the manifest', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c);
    const d = await w.seat({ plugins: [{ ...GAME, cores: new Map([[CORE.hash, { ...CORE }]]) }] });
    let asked = 0;
    const real = d.judge.proofBytes, judge = Object.assign((...a) => real(...a), { read: real.read, ready: async (x) => { const had = !!heldGame(GID), ok = await real.ready(x); if (!had) asked++; return ok; } });
    const { desk, start } = await deskFor(w, d, [[c, left[0]]], { run: { judge, handles: () => false } });
    holdManifest(GAME.manifest);   // deskFor let it go to build the start: the hosting seat holds it
    const done = await desk.pass();
    assert.deepEqual(done.filter((x) => x.start === start(0)).map((x) => x.dropped), [true], JSON.stringify(done));
    assert.equal(asked, 0);
    assert.equal(d.judge.held().length, 0, 'no package fetched');
  } finally { await w.close(); }
});

// THE ESCROW DESK AND THE START DESK draw a round's panels and seats too (kanban #7759)

/** An escrow desk on the seat `d` over one confirmed escrow for each of `cases` ([round's contract, accused key hex]), each under that round's real panels, as the seat `host` draws them. */
function escrowFor(w, d, host, cases) {
  const clocks = holdClocksOf(cases[0][0].networkId), censusKey = KEYS[23], logs = [], drawn = [], db = new DatabaseSync(':memory:'), confirmed = new Map(), proofs = [];
  db.exec('CREATE TABLE slash_holds (start TEXT PRIMARY KEY, height INTEGER NOT NULL, round_id TEXT, proof_id TEXT, node TEXT NOT NULL, census_key TEXT, rate INTEGER)');
  holdManifest(GAME.manifest);
  const panels = cases.map(([c]) => { const p = host.roster.slashPanelsFor(roundId(c), { posted: c }); assert.equal(p.ok, true, p.why); return p; });
  releaseManifest(GID);
  cases.forEach(([c, accused], n) => {
    const proof = w.proofAgainst(c, accused), start = toHex(b32(0x40 + n));
    const output = slashEscrowOutput({ panelA: panels[n].panelA, panelB: panels[n].panelB, censusKey, fallbackBlocks: clocks.fallbackBlocks }, { tweakPoint });
    proofs.push(proof);
    confirmed.set(start, { txid: toHex(b32(0x60 + n)), deep: true, tableId: toHex(b32(0x80 + n)), table: { version: 1, outputs: [{ pays: 'escrow', value: 100000n, script: output.script }] } });
    db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, census_key, rate) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(start, 1000 + n, toHex(roundId(c)), toHex(fraudProofHash(proof)), accused, toHex(censusKey), 2);
  });
  const none = () => null;
  const desk = createSlashEscrow({ secret: SECRETS[0], me: toHex(schnorr.getPublicKey(b32(99))), clocks, db, tweakPoint, tipHeight: async () => 1100, entriesAtTip: async () => [],
    txOut: async () => ({ confirmations: 5 }), fetchProof: async (id) => proofs.find((p) => toHex(fraudProofHash(p)) === toHex(id)) || null, judge: d.judge.proofBytes,
    panelsOf: (c, rid) => { drawn.push(['panels', toHex(rid), !!heldGame(GID)]); return d.roster.slashPanelsFor(rid, { posted: c }); },
    seatsOf: async (c) => { drawn.push(['seats', toHex(roundId(c)), !!heldGame(GID)]); return []; },
    holdersOf: async () => [{ key: toHex(KEYS[1]), shares: 1 }], heldKey: none, thresholdOf: none, urlOf: () => 'http://127.0.0.1:1', log: (l) => logs.push(l),
    confirmedOf: async (start) => confirmed.get(start) || null, peers: () => [], getJson: async () => { throw new Error('nobody is asked here'); }, askPeers: async () => null });
  return { desk, logs, drawn };
}

test('the escrow of a later round\'s slash on a seat without the game: the manifest is held before the panels and the seats are drawn', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), host = await w.seat(), d = await w.seat();
    const { desk, logs, drawn } = escrowFor(w, d, host, [[c, left[0]]]);
    await desk.pass();
    assert.equal(logs.filter((l) => /cannot rebuild/.test(l)).length, 0, logs.join('\n'));
    assert.deepEqual(drawn.map(([what, , held]) => [what, held]), [['panels', true], ['seats', true]], logs.join('\n'));
  } finally { await w.close(); }
});

test('an escrow whose game manifest no seat hands over waits, says so once over two passes, and the other escrow of the pass goes on', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), first = seriesRound(w.template, 0);
    const host = await w.seat(), accused = w.drawn(host, first).find((k) => k !== left[0]);
    // the package is at no peer; the series' line is read here
    const d = await w.seat({ series: [w.template], peers: [] });
    const { desk, logs, drawn } = escrowFor(w, d, host, [[c, left[0]], [first, accused]]);
    await desk.pass(); await desk.pass();
    assert.equal(logs.filter((l) => /could not fetch that round's game manifest/.test(l)).length, 1, logs.join('\n'));
    assert.equal(logs.filter((l) => /cannot rebuild/.test(l)).length, 0, logs.join('\n'));
    assert.equal(drawn.some(([, rid]) => rid === toHex(roundId(c))), false, 'nothing drawn for the one that waits');
    assert.equal(drawn.filter(([what, rid]) => what === 'seats' && rid === toHex(roundId(first))).length, 2, 'the other one went on in both passes');
  } finally { await w.close(); }
});

/** THE CENSUS KEY of the start below: degree 3 under an even key, threshold 4; one seat holds 4 of its 6 shares. */
const dealtKey = (() => {
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n, secret = (n) => b32(0xc8 + n), scalar = (b) => BigInt(`0x${toHex(b)}`) % N;
  let a0 = scalar(secret(1));
  if (secp256k1.getPublicKey(secret(1), true)[0] === 3) a0 = N - a0;
  const co = [a0, scalar(secret(2)), scalar(secret(3)), scalar(secret(4))];
  const publicKey = schnorr.getPublicKey(secret(1));
  return { publicKey, held: { shares: new Map([1, 2, 3, 4].map((x) => [x, co.reduce((sum, k, i) => (sum + k * BigInt(x) ** BigInt(i)) % N, 0n)])),
    record: encodeCensusKeyRecord({ networkId: new Uint8Array(32), epoch: 1, publicKey, censusHeight: 100, totalShares: 6, threshold: 4, transcriptHash: new Uint8Array(32) }) } };
})();

/** A start that pays the hold of `c`'s real panels (drawn by the seat `host`), asked of the start desk of the seat `d`: what its census signer is given, and the start's digest.
 *  `said` the contract its proof carries, `signer` the node whose key signs the presig. */
function startFor(w, d, host, c, accused, { said = c, signer = null } = {}) {
  const i = KEYS.findIndex((k) => toHex(k) === accused), found = w.bondOf(i), proof = w.proofAgainst(said, accused), censusKey = dealtKey.publicKey;
  const clocks = holdClocksOf(c.networkId), tip = c.censusHeight + 1000, script = fromHex(`5120${'74'.repeat(32)}`);
  const entry = { txid: found.txid, vout: found.vout, pubkey: KEYS[i], bondSats: '100000', script, hold: null,
    advert: { bondScriptTemplateVersion: BOND_TEMPLATE_V3, censusKey, ownerPubkey: b32(0x0e), bondMaturityHeight: 9000000 } };
  const holdFor = (panels) => holdOutputKey({ ownerKey: entry.advert.ownerPubkey, censusKey, bondMaturity: entry.advert.bondMaturityHeight, ...clocks, panelA: panels.panelA, panelB: panels.panelB }, { tweakPoint });
  holdManifest(GAME.manifest);
  const real = host.roster.slashPanelsFor(roundId(c), { posted: c });
  releaseManifest(GID);
  assert.equal(real.ok, true, real.why);
  const hold = holdFor(real), bond = { txid: entry.txid, vout: entry.vout, value: 100000n, script };
  const presig = signSlashPresig(slashPresigDigest({ bond, nodeKey: KEYS[i], censusKey, holdScript: hold.script }), (x) => schnorr.sign(x, SECRETS[signer ?? i]));
  const { tx, prevouts } = buildSlashStart({ bond, holdScript: hold.script, proofId: fraudProofHash(proof), slashHeight: tip, hint: new TextEncoder().encode('arena'),
    fee: { txid: b32(4), vout: 0, value: 700n, script: fromHex(`5120${'44'.repeat(32)}`) } });
  const desk = createSlashStarter({ key: KEYS[0], network: 'regtest', db: new DatabaseSync(':memory:'), store: { held: () => dealtKey.held }, thresholdOf: () => 4, totalOf: () => 6,
    tipHeight: async () => tip, entriesAtTip: async () => [entry], heldProofs: async () => [], bytesOf: () => null, judge: d.judge.proofBytes,
    holdsFor: (e, rid, contract) => { const p = d.roster.slashPanelsFor(rid, { posted: contract }); return p.ok ? { holds: [{ script: holdFor(p).script }] } : { holds: [], why: p.why }; },
    feeCoin: async () => ({ ok: false }), send: async () => { throw new Error('nothing is sent here'); }, urlsOf: () => [], log: () => {} });
  const request = { proof: toHex(proof), presig: toHex(presig), prevouts: prevouts.map((p) => ({ value: String(p.value), script: toHex(p.script) })),
    tx: { version: tx.version, locktime: tx.locktime, inputs: tx.inputs.map((x) => ({ ...x, txid: toHex(x.txid) })), outputs: tx.outputs.map((o) => ({ value: String(o.value), script: toHex(o.script) })) } };
  return { desk, request, digest: slashStartDigest({ tx, prevouts, nodeKey: KEYS[i], censusKey }) };
}

test('a co-sign request for a start of a later round on a seat without the game: the manifest is fetched and the start is signed', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), host = await w.seat(), d = await w.seat();
    const { desk, request, digest } = startFor(w, d, host, c, left[0]);
    assert.equal(heldGame(GID), null, 'no manifest before the ask');
    assert.equal(w.asked.length, 0, 'no package asked for before it');
    const got = await gatherCensusSignature({ request, digest, publicKey: dealtKey.publicKey, threshold: 4, urls: [], own: desk.signer });
    assert.equal(got.ok, true, `${got.why} ${JSON.stringify(got.refused)}`);
    assert.equal(schnorr.verify(got.signature, digest, dealtKey.publicKey), true);
    assert.equal(d.judge.held().includes(GID), true);
    assert.deepEqual(w.asked, [GID], 'fetched once');
  } finally { await w.close(); }
});

// ONLY A SIGNED START MAKES A SEAT FETCH (kanban #7759): the presig and the round's contract are read before the manifest is asked for
test('a co-sign request with a bad presig, or with a contract that is not the round\'s, is refused and asks for no package', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), host = await w.seat(), d = await w.seat();
    w.games.delete(GID);   // nobody serves the game
    const i = KEYS.findIndex((k) => toHex(k) === left[0]);
    const forged = startFor(w, d, host, c, left[0], { signer: (i + 1) % KEYS.length });
    assert.deepEqual(await forged.desk.signer.takeCommit(forged.request), { ok: false, why: 'that slash_presig does not verify' });
    const lied = startFor(w, d, host, c, left[0], { said: { ...c, minScore: c.minScore + 1 } });
    const got = await lied.desk.signer.takeCommit(lied.request);
    assert.equal(got.ok, false);
    assert.match(got.why, /the contract in that proof is not the round's/);
    assert.deepEqual(w.asked, [], 'no package asked for');
    // the same seat asks as soon as a start passes both
    const good = startFor(w, d, host, c, left[0]);
    assert.equal((await good.desk.signer.takeCommit(good.request)).wait, true);
    assert.equal(w.asked.includes(GID), true);
  } finally { await w.close(); }
});

test('a co-sign request whose game manifest no seat hands over is answered wait, never a final no', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, { left } = await honest(w, c), host = await w.seat();
    const d = await w.seat({ series: [w.template], peers: [] });
    const { desk, request } = startFor(w, d, host, c, left[0]);
    const got = await desk.signer.takeCommit(request);
    assert.equal(got.ok, false);
    assert.equal(got.wait, true, got.why);
    assert.match(got.why, /manifest/);
  } finally { await w.close(); }
});

// A DRAW AFTER A WAIT ASKS AGAIN (kanban #7759): the manifest may be let go between the judge's `ready` and the draw
test('an AUDIT\'s holder asks again before it draws who could audit: a manifest let go while the core was fetched is no draw', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, rid = roundId(c), bond = w.bondOf(0);
    const entry = { roundId: rid, playerPubkey: b32(0xa1), sessionPubkey: b32(8), stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
      worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n },
      feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
    const audit = { roundId: rid, resultsHash: b32(4), nodePubkey: KEYS[0], atMs: 1n, vrfProof: new Uint8Array(AUDIT_PROOF_BYTES) };
    const named = encodeAuditSlashProof({ roundId: rid, entryId: entryId(entry), playerPubkey: entry.playerPubkey, nodePubkey: KEYS[0], auditId: b32(1), contradictedRunId: b32(2), transcriptHash: b32(3),
      bondTxid: bond.txid, bondVout: bond.vout });
    const proof = encodeFraudProof({ contract: encodeRoundContract(c), entry: encodeEntryContract(entry), bundle: b32(9), evidence: joinAuditSlashEvidence(named, encodeAudit(audit), new Uint8Array(64), []) });
    for (const letGo of [false, true]) {
      releaseManifest(GID);
      let fetches = 0; const draws = [];
      const judge = createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => ({ ok: true, committee: [] }), censusOf: () => ({ ok: true, entries: [] }),
        manifestFetch: async () => { fetches += 1; holdManifest(GAME.manifest); return GAME.manifest; }, coreOf: () => null,
        coreFetch: async () => { if (letGo) releaseManifest(GID); return { name: CORE.name }; }, beaconOf: () => ({ ok: true, hash: b32(1) }), replayRunOf: () => null,
        auditSetOf: () => { draws.push(!!heldGame(GID)); return null; } });
      const got = await judge(proof);
      assert.equal(got.verdict, undefined, got.why);
      assert.equal(fetches, 1, got.why);
      assert.deepEqual(draws, letGo ? [] : [true], got.why);
      if (letGo) assert.match(got.why, /manifest/);
    }
  } finally { await w.close(); }
});

test('a named claim\'s judge asks again before it draws who the round may pay: a manifest let go while the federation is read or the package is asked for is no draw', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, rid = roundId(c), bond = w.bondOf(0), op = (n, outIdx) => ({ txid: b32(n), outIdx });
    const entry = { roundId: rid, playerPubkey: b32(0xa1), sessionPubkey: b32(8), stakeCommitment: b32(7), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0,
      worldSecret: b32(0x5e), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: b32(0x21), stakeLockOutpoint: op(0x31, 0n), feeLockOutpoint: op(0x31, 1n), claimKeyAttestationRef: new Uint8Array(32) };
    const table = { roundId: rid, rows: [], nonce: new Uint8Array(8), claims: [{ entryId: entryId(entry), outpoint: entry.feeLockOutpoint, amountMsat: entry.feeMsat, kind: 'fee' }],
      payouts: [{ payoutPk: Uint8Array.from([2, ...b32(0x66)]), msat: 1000n }] };
    const proofOf = (row) => { const tabled = row === NAMED_ROW_OFF_TABLE;
      const named = namedClaimProofBody({ row, roundId: rid, accused: KEYS[0], spendTxid: 'dd'.repeat(32), tableId: tabled ? settlementTableId(table) : null, advert: { nodePubkey: KEYS[0], bondTxid: bond.txid, bondVout: bond.vout } });
      return encodeFraudProof({ contract: encodeRoundContract(c), evidence: joinNamedClaimEvidence(encodeSlashProof(named), { row, config: Uint8Array.from([9]), firstSession: 3, sessions: [Uint8Array.from([1])],
        table: tabled ? encodeSettlementTable(table) : new Uint8Array(0), entries: [entry], preimages: [], finals: [] }) }); };
    for (const row of [NAMED_ROW_OFF_TABLE, NAMED_ROW_PAYEE]) for (const letGo of [false, true]) {
      releaseManifest(GID);
      let fetches = 0; const draws = [];
      const judge = createProofJudge({ contractIs: async () => ({ ok: true }), committeeOf: () => ({ ok: true, committee: [] }), censusOf: () => ({ ok: true, entries: [] }), coreOf: () => null,
        beaconOf: () => ({ ok: false }), replayRunOf: () => null, claimRead: async () => null, entriesOf: () => null,
        // the second ask is the judgement's own: no seat hands the package over any more
        manifestFetch: async () => { fetches += 1; if (letGo && fetches > 1 && row === NAMED_ROW_PAYEE) { releaseManifest(GID); return null; } holdManifest(GAME.manifest); return GAME.manifest; },
        clientOf: async () => ({ fees: async () => { if (letGo) releaseManifest(GID); return { ppm: 0n, baseMsat: 0n }; } }),
        payeesOf: async () => { draws.push(!!heldGame(GID)); return null; } });
      const got = await judge(proofOf(row));
      assert.equal(got.verdict, undefined, got.why);
      assert.equal(fetches, 2, got.why);
      assert.deepEqual(draws, letGo ? [] : [true], `row ${row}: ${got.why}`);
      if (letGo) assert.match(got.why, /manifest/);
    }
  } finally { await w.close(); }
});

test('a release\'s losses ask again before each draw: a manifest let go while the seats are read is no draw', async () => {
  const w = await tableWorld();
  try {
    const [c] = w.rounds, rid = roundId(c), d = await w.seat(), real = d.roster.committeeFor.bind(d.roster), draws = [];
    d.roster.committeeFor = (...a) => { draws.push(!!heldGame(GID)); return real(...a); };
    const held = { offence: 'DOUBLE_RESULT', playerPubkey: b32(0xa1) };
    for (const ask of [() => d.judge.lossesFor({ contract: c, rid, held }), () => d.judge.lossesOn({ contract: c, rid, held, entries: [], shown: [] })]) {
      holdManifest(GAME.manifest); draws.length = 0;
      const answer = ask();
      releaseManifest(GID);   // while the seats are asked how the round settled
      const got = await answer;
      assert.ok(draws.length > 0, 'it drew while the manifest was held');
      assert.equal(draws.every(Boolean), true, `a draw with no manifest: ${draws}`);
      assert.equal(got.ok, false);
      assert.match(got.why, /manifest/);
    }
  } finally { await w.close(); }
});

test('the losses of a slashed round on a seat without the game: its rule is read off the manifest the judge holds, and fetched for a first round too', async () => {
  const w = await tableWorld();
  try {
    const later = w.rounds[0], first = seriesRound(w.template, 0), held = { offence: 'REPLAY_CONTRADICTS', playerPubkey: b32(0xa1) };
    const losses = (d, c) => d.judge.lossesOn({ contract: c, rid: roundId(c), held, entries: [], shown: [] });
    // a closing over no entry: the rule was read once the answer is about the entries (what the losses are then: slash-made-up-entry-6109.test.js)
    const ruleRead = (got) => { assert.equal(got.unreadable, true, got.why); assert.match(got.why, /no entry for/); };
    // the judge holds the manifest, as it does once it has judged the proof
    const d = await w.seat(); await d.judge.gameOf(later);
    assert.ok(heldGame(GID)); w.asked.length = 0;
    const got = await losses(d, later);
    ruleRead(got);
    assert.equal(w.asked.length, 0, 'the manifest was held');
    // a first round is drawn with no manifest, so nothing before the losses asked for one
    releaseManifest(GID);
    const e = await w.seat(), one = await losses(e, first);
    ruleRead(one);
    assert.deepEqual(w.asked, [GID]);
    // and a seat that hosts the game asks nobody
    releaseManifest(GID); w.asked.length = 0;
    const host = await w.seat({ plugins: [{ ...GAME, cores: new Map([[CORE.hash, { ...CORE }]]) }] }), h = await losses(host, first);
    ruleRead(h);
    assert.deepEqual(w.asked, []);
  } finally { await w.close(); }
});
