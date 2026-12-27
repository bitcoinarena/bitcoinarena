// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SERVER'S OWN JUDGE ASKS THE NETWORK (kanban #7216, #6611, #6262): a seat that never held a round reads the series' template, the audited run's result and the reasons
// for a FORFEIT over the real doors of the seats that did. The arbiter tool holds a series round's contract to its series the same way.
import { stubBitcoind, COINBASE } from './stub-bitcoind.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { replay } from '../src/replay.js';
import { coreForRound } from '../src/arbiter.js';
import { resultFrom } from '../src/verdict.js';
import { agreedRunsOf } from '../src/audit-seat.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { auditAlpha, auditId, encodeAudit, vrfSecretFor } from '../../arena-protocol/src/auditor.js';
import { SUITE_SECP256K1_TAI, makeVrf } from '../../arena-protocol/src/vrf.js';
import { encodeObjectionBundle, objectionId } from '../../arena-protocol/src/objection.js';
import { decodeCheckpoint, splitSigned } from '../../arena-protocol/src/checkpoint.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { decodeTranscript, encodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { encodeAuditSlashProof, encodeFraudProof, encodeSlashProof, fraudProofHash, joinAuditSlashEvidence, joinDoubleSlashEvidence } from '../../arena-protocol/src/slash.js';
import { encodePlayerResult, joinSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { decodeRoundContract, encodeEntryContract, encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { seriesId, seriesRound, seriesIndexAt, seriesTemplate } from '../../arena-protocol/src/series.js';
import { seriesLineOf } from '../../arena-protocol/src/series-line.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { copiedRound, playedRound, accuse, b32, SEED, HOSTED, BOND } from './forfeit-round.js';

const close = (d) => d.close();
/** A seat that never held the round: its chain's answers are given, everything it asks of others goes over HTTP. `at` seat key hex -> url, `extra` more census entries. */
async function stranger(keys, { at = new Map(), extra = [], peers = [] } = {}) {
  const d = await serve(openStore(':memory:'), { plugins: HOSTED, port: 0, peers });
  const entries = [...keys.map((pubkey) => ({ pubkey, ...BOND, bondSats: 100000n, roles: ['game'], advert: { nodePubkey: pubkey, endpoint: at.get(toHex(pubkey)) || null } })), ...extra];
  d.roster.committeeFor = () => ({ ok: true, committee: keys.map((pubkey) => ({ pubkey })) });
  d.roster.censusFor = () => ({ ok: true, entries });
  d.verifier.proofBeacon = () => ({ ok: true, hash: b32(1) });
  d.verifier.proofReplay = () => async (form, e, o) => replay(form, e, { ...o, seedWord: SEED });
  return d;
}
/** The round's seats as daemons on their own stores. */
async function served(w) {
  const seats = [];
  for (const db of w.stores) seats.push(await serve(db, { plugins: HOSTED, port: 0 }));
  return { seats, at: new Map(seats.map((d) => [toHex(d.round.pubkey), `ws://127.0.0.1:${d.port}`])) };
}

test('a FORFEIT the rules demand: cleared over the seats\' doors, and by a justification handed to a seat that knows nobody', { timeout: 60000 }, async () => {
  const w = copiedRound(), proof = accuse(w, w.seats[0], w.copy), keys = w.seats.map((s) => s.pubkey), { seats, at } = await served(w), open = [...seats];
  try {
    const judge = await stranger(keys, { at }), alone = await stranger(keys); open.push(judge, alone);
    const v = await judge.judge.proofBytes(proof);
    assert.equal(v.verdict, false, v.why);
    assert.equal((await alone.judge.proofBytes(proof)).verdict, undefined);
    const q = `round=${toHex(w.rid)}&entry=${toHex(w.copy.eid)}`;
    const { reason } = await (await fetch(`http://127.0.0.1:${seats[3].port}/forfeit-reason?${q}`)).json();
    const post = async (body, more = q) => (await fetch(`http://127.0.0.1:${alone.port}/forfeit-reason?${more}`, { method: 'POST', body: JSON.stringify(body) })).status;
    assert.equal(await post({ ...reason, kind: 'fork', marks: [] }), 422);
    assert.equal(await post(reason, `round=${toHex(w.rid)}&entry=${toHex(b32(3))}`), 404, 'an entry it was asked nothing about');
    assert.equal(await post(reason), 201);
    assert.equal((await alone.judge.proofBytes(proof)).verdict, false);
    assert.equal((await fetch(`http://127.0.0.1:${seats[3].port}/forfeit-reason?round=${toHex(w.rid)}&entry=${toHex(w.original.eid)}&ask=${toHex(b32(1))}`)).status, 409);
  } finally { for (const d of open) await close(d); }
});

test('a FORFEIT no rule demands: guilty on the word of the seats that held the round', { timeout: 60000 }, async () => {
  const w = playedRound(), proof = accuse(w, w.seats[0], w.player), { seats, at } = await served(w), open = [...seats];
  try {
    const judge = await stranger(w.seats.map((s) => s.pubkey), { at }); open.push(judge);
    const v = await judge.judge.proofBytes(proof);
    assert.equal(v.verdict, true, v.why);
    assert.match(v.why, /6 seats of the round signed/);
  } finally { for (const d of open) await close(d); }
});

test('an AUDIT: the vouched run\'s result is read at the round\'s seats, and a transcript cut short is no proof', { timeout: 60000 }, async () => {
  const w = playedRound(), { player } = w, keys = w.seats.map((s) => s.pubkey), contract = decodeRoundContract(new Uint8Array(w.seats[0].get(w.rid).contract));
  for (const s of w.seats) accuse(w, s, player, { honest: true });
  const agreed = agreedRunsOf({ contract, committee: keys, entries: [{ entryId: player.eid, results: w.seats[0].results(w.rid, player.eid).concat(...w.seats.slice(1).map((s) => s.results(w.rid, player.eid))).map((r) => r.bytes) }] });
  assert.equal(agreed.ok, true, agreed.why);
  const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI }), sk = b32(0x21), pubkey = schnorr.getPublicKey(sk), vrfProof = vrf.prove(vrfSecretFor(sk, secp256k1.Point), auditAlpha(w.rid));
  const audit = { roundId: w.rid, resultsHash: agreed.resultsHash, nodePubkey: pubkey, atMs: BigInt(windowsOf(contract).openMs) + 1000n, vrfProof, tickHash: b32(9) }, bond = { txid: b32(0xa7), vout: 7 };
  const { seats, at } = await served(w), open = [...seats];
  try {
    const entry = { pubkey, ...bond, bondSats: 100000n, roles: ['audit'], advert: { nodePubkey: pubkey } };
    const [judge, alone] = [await stranger(keys, { at, extra: [entry] }), await stranger(keys, { extra: [entry] })]; open.push(judge, alone);
    const whole = decodeTranscript(w.seats[0].canonicalTranscript(w.rid, player.eid).bytes), marks = whole.marks.slice(0, -1), last = decodeCheckpoint(splitSigned(marks[marks.length - 1]).body);
    const cut = { ...whole, marks, batches: whole.batches.slice(0, whole.batches.findIndex((b) => toHex(batchId(b)) === toHex(last.inputChainHash)) + 1) };
    const receipts = w.seats[0].receipts(w.rid, player.eid).bytes, transcript = encodeTranscript(cut), th = transcriptHashFor(cut, contract.protocolVersion);
    const form = { ticks: cut.batches.flatMap((b) => b.ticks.map((words, i) => ({ tick: b.firstTick + i, words }))), liquidations: [], loads: [], samples: [], tapes: [] };
    const ran = resultFrom({ answer: replay(form, player.entry, { core: coreForRound(contract, w.rid, HOSTED), seedWord: SEED }), contract, entry: player.entry, transcript: { ...cut, hash: th }, entryId: player.eid, nodePubkey: new Uint8Array(32), stopped: true });
    assert.equal(ran.ok, true, ran.why);
    const osk = b32(0x77), objection = { roundId: w.rid, playerPubkey: player.entry.playerPubkey, transcriptHash: th, signedResultId: agreed.runs[0].runId, claimedOutcome: ran.result.outcome, claimedScore: ran.result.score, objectorPubkey: schnorr.getPublicKey(osk), atMs: audit.atMs };
    const bundle = encodeObjectionBundle({ objection, signature: schnorr.sign(objectionId(objection), osk), transcript, receipts });
    const evidence = joinAuditSlashEvidence(encodeAuditSlashProof({ roundId: w.rid, entryId: player.eid, playerPubkey: player.entry.playerPubkey, nodePubkey: pubkey, auditId: auditId(audit), contradictedRunId: agreed.runs[0].runId, transcriptHash: th, bondTxid: bond.txid, bondVout: bond.vout }),
      encodeAudit(audit), schnorr.sign(auditId(audit), sk), agreed.runs);
    const proof = encodeFraudProof({ evidence, contract: encodeRoundContract(contract), entry: encodeEntryContract(player.entry), bundle });
    const v = await judge.judge.proofBytes(proof);
    assert.equal(v.verdict, false, v.why);
    assert.match(v.why, /not the one the vouched run was signed over/);
    const u = await alone.judge.proofBytes(proof);
    assert.equal(u.verdict, undefined, u.why);
    assert.match(u.why, /which transcript that run was signed over/, 'everything else of that proof stands');
  } finally { for (const d of open) await close(d); }
});

// A SERIES ROUND AND TWO RESULTS OF ONE SIGNER: the round's own contract, and one with another score floor under the same id
const signer = b32(0x44), SIGNER = schnorr.getPublicKey(signer);
function seriesFixture() {
  const w = playedRound(), c = decodeRoundContract(new Uint8Array(w.seats[0].get(w.rid).contract));
  const template = seriesTemplate({ ...c, protocolVersion: 2 }, seriesIndexAt(c.networkId, 1790700000000)), real = seriesRound(template, 7), rid = roundId(real);
  const signed = [900, 700].map((score) => { const r = { roundId: rid, playerPubkey: b32(0xa1), outcome: 'DELIVERED', score, transcriptHash: b32(0x21), simCoreHash: real.simCoreHash, nodePubkey: SIGNER };
    return { id: resultId(r), bytes: joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), signer)) }; }).sort((a, b) => (toHex(a.id) < toHex(b.id) ? -1 : 1));
  const proofOf = (contract) => encodeFraudProof({ contract: encodeRoundContract(contract), evidence: joinDoubleSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: b32(0xa1), nodePubkey: SIGNER,
    transcriptHash: signed[1].id, signedResultId: signed[0].id, bondTxid: BOND.txid, bondVout: BOND.vout }), signed[0].bytes, signed[1].bytes) });
  return { template, rid, own: proofOf(real), other: proofOf({ ...real, minScore: 600 }) };
}
/** A seat that hands the series' line and lists `proofs`. */
async function lineSeat(template, proofs = [], round = null) {
  const asked = [], http = createServer((req, res) => {
    const url = new URL(req.url, 'http://x'); asked.push(url.pathname);
    if (template && url.pathname === '/series-template' && url.searchParams.get('id') === toHex(seriesId(template))) return res.end(seriesLineOf(template, encodeRoundContract));
    if (url.pathname === '/slashes') return res.end(JSON.stringify({ doubleSlashes: proofs.map((p) => ({ proof: toHex(fraudProofHash(p)), node: toHex(SIGNER), round: toHex(round), entry: '00'.repeat(32) })) }));
    const p = proofs.find((x) => url.pathname === `/slash/${toHex(fraudProofHash(x))}`);
    if (p) return res.end(Buffer.from(p));
    res.statusCode = 404; return res.end();
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${http.address().port}`, asked, close: () => new Promise((r) => http.close(r)) };
}

test('a series this seat never held: its template is read from the network\'s seats, and a proof is judged on the round\'s own contract only', { timeout: 60000 }, async () => {
  const { template, own, other } = seriesFixture(), line = await lineSeat(template), blank = await lineSeat(null), open = [];
  try {
    const [knows, not] = [await stranger([SIGNER], { peers: [line.url] }), await stranger([SIGNER], { peers: [blank.url] })]; open.push(knows, not);
    const no = await knows.judge.proofBytes(other), yes = await knows.judge.proofBytes(own);
    assert.equal(no.verdict, false, no.why);
    assert.equal(yes.verdict, true, yes.why);
    assert.equal(line.asked.filter((p) => p === '/series-template').length, 1, 'the template found is kept');
    assert.equal((await not.judge.proofBytes(own)).verdict, undefined);
    assert.ok(blank.asked.includes('/series-template'));
  } finally { for (const d of open) await close(d); await line.close(); await blank.close(); }
});

test('the arbiter tool holds a listed proof\'s contract to its series, read from the seats', { timeout: 60000 }, async () => {
  const { template, rid, own, other } = seriesFixture(), dir = mkdtempSync(join(tmpdir(), 'arbiter-7216-'));
  writeFileSync(join(dir, 'cookie'), 'u:p');
  // the tool reads its chain before it handles a proof: 21 blocks with nothing in them
  const chain = await stubBitcoind({ firstHeight: 100, blocks: Array.from({ length: 21 }, () => ({ transactions: [COINBASE] })) }, 120, Math.floor(Date.now() / 1000));
  const run = async (seat) => new Promise((done) => execFile(process.execPath, [new URL('../tools/arbiter.mjs', import.meta.url).pathname, '--once'],
    { timeout: 50000, env: { ...process.env, ARENA_ARBITER_NETWORK: 'regtest', ARENA_ARBITER_SEATS: seat.url, ARENA_BITCOIND_URL: chain.url, ARENA_ARBITER_LOOKBACK: '20', ARENA_BITCOIND_COOKIE: join(dir, 'cookie'), ARENA_ARBITER_PORT: '0' } },
    (_e, out, err) => done(`${out}${err}`)));
  const line = await lineSeat(template, [own, other], rid), blank = await lineSeat(null, [own], rid);
  const said = (out, proof) => out.split('\n').find((l) => l.includes(toHex(fraudProofHash(proof)).slice(0, 16))) || out;
  try {
    const out = await run(line);
    assert.match(said(out, other), /the contract in that proof: .*as the series derives it/);
    assert.match(said(out, other), /"done":true/);
    assert.doesNotMatch(said(out, own), /the contract in that proof/, 'the round\'s own goes on to the chain, which holds no census here');
    const dark = said(await run(blank), own);
    assert.match(dark, /cannot say whether that contract is the round's/);
    assert.match(dark, /"done":false/);
  } finally { await line.close(); await blank.close(); await chain.close(); }
});
