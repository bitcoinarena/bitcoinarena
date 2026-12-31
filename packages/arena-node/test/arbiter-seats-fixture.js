// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The seven seats of a sevenSignerNodes round as doors an arbiter run can ask: /s<i> is node i, announced under its own node key.
import { createServer } from 'node:http';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import assert from 'node:assert/strict';
import { sevenSignerNodes, object, wait, b32, WINDOW_MS, loaded, bedFrom, playFor, LOSER, GENESIS_HASH } from './window-fixture.js';
import { testNow } from './test-clock.js';
import { COINBASE } from './stub-bitcoind.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { decodeRoundContract, decodeEntryContract, encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { encodePlayerResult, decodePlayerResult, joinSignedResult, splitSignedResult, resultId } from '../../arena-protocol/src/result.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { encodeSlashProof, encodeFraudProof, decodeFraudProof, joinSlashEvidence, splitSlashEvidence, orderedResultIds, joinDoubleSlashEvidence, encodeAuditSlashProof, joinAuditSlashEvidence, fraudProofHash } from '../../arena-protocol/src/slash.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { deriveCensus } from '../../arena-protocol/src/census.js';
import { bondSetFor } from '../src/curve.js';
import { runId } from '../src/verdict.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { bondTransaction } from '../../arena-protocol/tools/bond.js';
import { makeVrf, SUITE_SECP256K1_TAI } from '../../arena-protocol/src/vrf.js';
import { auditAlpha, auditId, auditResultsHash, encodeAudit, vrfSecretFor } from '../../arena-protocol/src/auditor.js';
import { decodeObjectionBundle } from '../../arena-protocol/src/objection.js';
import { bondFor } from './curve.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { CORE } from '../../nextblock/src/adapter.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { batchId } from '../../arena-protocol/src/batch.js';
import { encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS } from '../../arena-protocol/src/checkpoint.js';
import { encodeCheckpointReceipt, receiptId, joinSignedReceipt } from '../../arena-protocol/src/receipt.js';
import { encodeTranscript, decodeTranscript, transcriptHashFor } from '../../arena-protocol/src/transcript.js';
import { buildObjectionBundle } from '../src/objection-bundle.js';

// THE FALSE ROUND'S DRIVE IS SHORT: every run of the service replays it, and these tests ask what a proof does to a bond, not how a long run replays (kanban #7793)
const SHORT = { ...LOSER, ticks: 100 };

/** `door(i, path)` answers [status, body, headers] for seat i's GET; null never answers. */
export async function seatDoors(w, door) {
  const secrets = [w.holder.round.identity.secret, ...w.others];
  let announcements = [];
  const server = createServer(async (req, res) => {
    const [, seat, path] = /^\/s(\d)(\/.*)$/.exec(req.url) || [];
    if (seat === undefined) { res.writeHead(404); return res.end(); }
    const said = await door(Number(seat), path, announcements);
    if (!said) return;
    res.writeHead(said[0], said[2]); res.end(said[1]);
  });
  server.keepAliveTimeout = 120000;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const bases = secrets.map((_, i) => `http://127.0.0.1:${server.address().port}/s${i}`);
  announcements = secrets.map((secret, i) => signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(secret)), endpoint: bases[i], atMs: Date.now() }, (m) => schnorr.sign(m, secret)));
  return { bases, announcements, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

/** Seven doors onto the holder: each hands what the holder holds, and every door lists every seat's address. `audit` rewrites each GET /audit-run. */
export const holderDoors = (w, { audit = (body) => body } = {}) => seatDoors(w, async (_i, path, announcements) => {
  if (path === '/address-announcements') return [200, JSON.stringify({ announcements })];
  const r = await fetch(`http://127.0.0.1:${w.holder.port}${path}`);
  const body = Buffer.from(await r.arrayBuffer());
  return [r.status, path.startsWith('/audit-run') ? audit(body) : body];
});

/**
 * A round of seven seats that settled FINAL on a false run: C's claimed win, which took what A was owed (B lost). `w` its nodes; `rows` its entries as GET /audit-run
 * hands them; `players` key hex -> name; `allListed` the holder's five proofs against the false signers, by name; `proofs` name -> bytes; `doubleOf(secret)` and
 * `puppetOf(secret)` file two more kinds of proof against a signer, `againOf(proof, secret, is)` one of the five again, and answer the name. With `auditor` (a secret) an eighth node is bonded to audit and nothing
 * else, and `auditOf()` files two proofs against it: `pays` for vouching for the false run the round settled on, `free` for a run it did not settle on.
 */
export async function falseRound({ auditor = null } = {}) {
  const auditorKey = auditor && schnorr.getPublicKey(auditor);
  const extraFor = auditor && ((c) => ({ 899985: [bondTransaction({ nodePubkey: auditorKey, operatorId: 'operator-audit', protocolVersions: Array.from({ length: c.protocolVersion || 1 }, (_, i) => i + 1), hostedGames: [NEXTBLOCK_GAME_ID], roles: ['audit'],
    endpoint: 'ws://auditor', region: 'eu-west', capacityClass: 1, softwareHash: b32(2), settlementCapabilities: 0, lightningCapabilities: 0, bondTxid: new Uint8Array(32), bondVout: 0,
    bondScriptTemplateVersion: 1, payoutPubkey: b32(3), guardianOf: [{ federationId: c.federationId, guardianKey: Uint8Array.from([0x02, ...b32(0x7a)]) }], timestamp: 1788700000000n },
  { previousTxid: b32(0xaf), previousVout: 0, outputKey: bondFor(auditorKey) })] }));
  const w = await sevenSignerNodes(WINDOW_MS, undefined, { finality: { everyMs: 100 }, endMs: testNow() + 4000, coinbase: COINBASE, extraFor, play: { agrees: SHORT, dissents: SHORT } });
  w.sign('dissents', (r) => ({ outcome: 'DELIVERED', score: r.score + 1000 }));
  const eid = w.runs.dissents.eid, { rid } = w;
  const contract = decodeRoundContract(new Uint8Array(w.holder.round.get(rid).contract));
  const view = w.slot.chainWith(contract);
  // THE BONDS AS THE CHAIN NAMES THEM, before a proof names one: the service reads the accused's off its own census
  const byTxid = new Map(view.blocks.flatMap((b) => b.transactions.map((raw) => [toHex(parseTransaction(raw).txid), raw])));
  const census = deriveCensus(view, { contract, bond: bondSetFor('regtest'), resolve: (e) => { const raw = byTxid.get(toHex(e.txid)); return raw ? { transaction: raw } : null; } });
  for (const e of census.entries) w.adverts.set(toHex(e.pubkey), { nodePubkey: e.pubkey, bondTxid: e.txid, bondVout: e.vout });
  // the seat's own re-run is there before the clock jumps and the others sign FINAL: signed too early, nobody signs the agreed run and no proof is ever filed. The seat asks for it
  // itself; one under way is waited for longer, but not for ever: a seat may re-run and record nothing (kanban #7750)
  const { verifier } = w.holder, rerun = verifier.rerun.bind(verifier);
  let underWay = 0, said = 'never asked for';
  verifier.rerun = async (...a) => { underWay++; try { const r = await rerun(...a); said = JSON.stringify(r); return r; } finally { underWay--; } };
  assert.equal((await object(w, eid)).status, 201);
  const own = () => w.holder.round.reruns(rid, eid).some((r) => toHex(r.signerNodePubkey) === toHex(w.holder.round.pubkey));
  for (let turn = 0; !own(); turn++) { assert.ok(turn < (underWay ? 1000 : 600), `the seat did not re-run the false run: ${said}`); await wait(100); }
  w.rerunBy('dissents', 4);
  const { state } = await w.finalNow('dissents'), filed = () => w.holder.round.slashProofs(rid, eid).length;
  for (let turn = 0; filed() < 5; turn++) { assert.ok(turn < 600, `only ${filed()} of 5 slash proofs, the run is ${state}`); await wait(100); }
  const base = `http://127.0.0.1:${w.holder.port}`;
  const list = await (await fetch(`${base}/slashes`)).json();
  const allListed = [...list.slashes].sort((a, b) => (a.proof < b.proof ? -1 : 1));
  const proofs = new Map();   // proof name -> its bytes, off the holder
  const serve = async (id) => proofs.set(id, new Uint8Array(await (await fetch(`${base}/slash/${id}`)).arrayBuffer()));
  for (const x of allListed) await serve(x.proof);

  const held = w.holder.round.results(rid, eid).map((r) => toHex(new Uint8Array(r.bytes)));
  const body = (hex) => decodePlayerResult(splitSignedResult(fromHex(hex)).body);
  const shape = body(held[0]);
  const signers = w.others.slice(0, 5);
  const final = (entry, result, by = signers) => by.map((secret) => toHex(signFinalSig({ roundId: rid, entryId: entryId(entry), runId: runId(result), signerPubkey: schnorr.getPublicKey(secret),
    signedAtMs: BigInt(windowsOf(contract).finalAfterMs) + 1000n }, (m) => schnorr.sign(m, secret))));
  const row = (entry, results, finals) => ({ id: toHex(entryId(entry)), entry: toHex(encodeEntryContract(entry)), results, reruns: [], finals });
  const real = new Uint8Array(w.holder.round.entry(eid)), C = decodeEntryContract(real);
  const other = (n) => ({ ...C, playerPubkey: schnorr.getPublicKey(b32(n)), stakeLockOutpoint: { txid: b32(n), outIdx: 0n }, feeLockOutpoint: { txid: b32(n), outIdx: 1n } });
  const settled = (entry, outcome, score, by = signers) => {
    const results = by.map((secret) => { const r = { ...shape, playerPubkey: entry.playerPubkey, outcome, score, transcriptHash: entry.playerPubkey, nodePubkey: schnorr.getPublicKey(secret) };
      return toHex(joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secret))); });
    return row(entry, results, final(entry, body(results[0]), by));
  };
  const A = other(0x11), B = other(0x22);
  // a second entry of the winner whose id sorts before the first one's, so which of them a table names does not turn on this run's ids
  let A2; for (let n = 0n; !A2 || toHex(entryId(A2)) > toHex(entryId(A)); n++) A2 = { ...A, stakeLockOutpoint: { txid: b32(0x12), outIdx: n }, feeLockOutpoint: { txid: b32(0x12), outIdx: 1n } };
  const falseRun = held.map(body).find((r) => r.outcome === 'DELIVERED');
  const rows = { A: settled(A, 'DELIVERED', contract.minScore + 10), B: settled(B, 'FAILED', 0), C: row(C, held, final(C, falseRun)) };
  rows.A2 = settled(A2, 'DELIVERED', contract.minScore + 9);   // a second run of the winner, signed as the first
  // a stranger's entry with a large stake, its result and FINAL signed by the two dishonest seats' own keys and no other
  const stranger = (n) => settled({ ...other(n), stakeMsat: 100_000_000n }, 'DELIVERED', contract.minScore + 50, w.others.slice(0, 2));
  rows.stranger = stranger(0xee);
  rows.stranger2 = stranger(0xef);
  rows.D = settled(other(0x33), 'DELIVERED', contract.minScore + 3);   // a loser nobody else lists: with no FINAL shown it is a run five signed
  const players = Object.fromEntries([['A', A], ['B', B], ['C', C]].map(([name, e]) => [toHex(e.playerPubkey), name]));

  const signedBy = (secret) => (r) => joinSignedResult(encodePlayerResult(r), schnorr.sign(resultId(r), secret));
  const named = (bytes) => { const name = toHex(fraudProofHash(bytes)); proofs.set(name, bytes); return name; };
  // AN OFFENCE THAT PAYS NO PLAYER: a signer's two results about one transcript (5A.3 row 1). `is` picks one of its many proofs by name
  const doubleOf = (secret, is = () => true) => {
    const key = schnorr.getPublicKey(secret), advert = w.adverts.get(toHex(key)), signed = signedBy(secret), one = { ...shape, nodePubkey: key };
    for (let more = 7; ; more++) {
      const two = { ...one, score: one.score + more };
      const ids = orderedResultIds(resultId(one), resultId(two));
      const [low, high] = toHex(resultId(one)) === toHex(ids.named) ? [one, two] : [two, one];
      const evidence = joinDoubleSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: one.playerPubkey, nodePubkey: key, transcriptHash: ids.other, signedResultId: ids.named, bondTxid: advert.bondTxid, bondVout: advert.bondVout }), signed(low), signed(high));
      const bytes = encodeFraudProof({ evidence, contract: new Uint8Array(w.holder.round.get(rid).contract) });
      if (is(toHex(fraudProofHash(bytes)))) return named(bytes);
    }
  };

  // THE HOLDER'S PROOF AGAINST A SIGNER, its false result signed again by the signer: another name for the same offence, drawn until `is` takes it
  const againOf = (proof, secret, is) => {
    const told = decodeFraudProof(proofs.get(proof)), { proofBytes, signedResult } = splitSlashEvidence(told.evidence);
    const lie = decodePlayerResult(splitSignedResult(signedResult).body);
    for (;;) {
      const bytes = encodeFraudProof({ ...told, evidence: joinSlashEvidence(proofBytes, signedBy(secret)(lie)) });
      if (is(toHex(fraudProofHash(bytes)))) return named(bytes);
    }
  };

  // A SIGNER'S PROOF AGAINST ITSELF, for a player of its own no seat lists: its receipt, its false result, the puppet's objection
  const puppetOf = async (secret) => {
    const key = schnorr.getPublicKey(secret), advert = w.adverts.get(toHex(key));
    const session = ed25519.utils.randomSecretKey();
    const Z = { ...other(0x77), sessionPubkey: ed25519.getPublicKey(session), joinTick: 0 }, zid = entryId(Z);
    const seed = w.slot.randomnessFor({ contract }).hash, who = { ...SHORT, key: Z.playerPubkey }, { words } = playFor(who, seed);
    const input = { roundId: rid, entryId: zid, previousHash: GENESIS_HASH, firstTick: 0, ticks: Array.from({ length: who.ticks }, (_, i) => words(i)), liquidations: [], loads: bedFrom(0) };
    const run = loaded(init(seedWordForEntry(Z, seed)));
    for (let i = 0; i < who.ticks; i++) step(run, ...words(i));
    const mark = { roundId: rid, entryId: zid, tick: who.ticks, stateHash: fromHex(stateHash(run)), inputChainHash: batchId(input), previousHash: NO_PREVIOUS, sessionPubkey: Z.sessionPubkey };
    const receipt = { checkpointId: checkpointId(mark), receivedAtMs: 1234n, nodePubkey: key };
    const receipts = joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), secret));
    const transcript = encodeTranscript({ roundId: rid, entryId: zid, batches: [input], marks: [joinSigned(encodeCheckpoint(mark), ed25519.sign(checkpointId(mark), session))] });
    const transcriptHash = transcriptHashFor(decodeTranscript(transcript), contract.protocolVersion);
    const lie = { ...shape, playerPubkey: Z.playerPubkey, transcriptHash, nodePubkey: key, outcome: 'DELIVERED', score: 1234 };
    const replayed = CORE.result(run);
    const { bundle } = await buildObjectionBundle({ base: '', roundId: rid, entryId: zid, signedRunId: runId(lie), playerPubkey: Z.playerPubkey,
      claimed: { outcome: replayed.outcome || 'FAILED', score: replayed.score || 0 }, transcript, receipts, protocolVersion: contract.protocolVersion });
    const evidence = joinSlashEvidence(encodeSlashProof({ roundId: rid, playerPubkey: Z.playerPubkey, nodePubkey: key, transcriptHash, signedResultId: resultId(lie), bondTxid: advert.bondTxid, bondVout: advert.bondVout }),
      signedBy(secret)(lie));
    const bytes = encodeFraudProof({ evidence, contract: new Uint8Array(w.holder.round.get(rid).contract), entry: encodeEntryContract(Z), bundle });
    return named(bytes);
  };

  // AN AUDITOR THAT VOUCHED FOR A FALSE RUN OF C'S (5A.3 row 3). `strayRun`: a run one seat signed and nobody settled on, so no player lost by it
  const strayRun = { ...falseRun, score: falseRun.score + 500, nodePubkey: schnorr.getPublicKey(w.others[5]) };
  if (auditor) rows.C.results.unshift(toHex(signedBy(w.others[5])(strayRun)));
  const auditOf = async () => {
    const vrf = makeVrf({ Point: secp256k1.Point, suite: SUITE_SECP256K1_TAI }), advert = w.adverts.get(toHex(auditorKey));
    const told = decodeFraudProof(proofs.get(allListed[0].proof)), { objection: o, transcript, receipts, inputs } = decodeObjectionBundle(told.bundle);
    const file = async (run) => {
      const audited = { entryId: entryId(C), runId: runId(run) };
      const a = { roundId: rid, resultsHash: auditResultsHash([{ entryId: audited.entryId, resultDigest: audited.runId }]), nodePubkey: auditorKey, atMs: contract.startTimeMs,
        vrfProof: vrf.prove(vrfSecretFor(auditor, secp256k1.Point), auditAlpha(rid)) };
      const { bundle, transcriptHash } = await buildObjectionBundle({ base: '', roundId: rid, entryId: audited.entryId, signedRunId: audited.runId, playerPubkey: C.playerPubkey,
        claimed: { outcome: o.claimedOutcome, score: o.claimedScore }, transcript, receipts, inputs, protocolVersion: contract.protocolVersion });
      const evidence = joinAuditSlashEvidence(encodeAuditSlashProof({ roundId: rid, entryId: audited.entryId, playerPubkey: C.playerPubkey, nodePubkey: auditorKey, auditId: auditId(a),
        contradictedRunId: audited.runId, transcriptHash, bondTxid: advert.bondTxid, bondVout: advert.bondVout }), encodeAudit(a), schnorr.sign(auditId(a), auditor), [audited]);
      return named(encodeFraudProof({ evidence, contract: told.contract, entry: told.entry, bundle }));
    };
    return { node: toHex(auditorKey), pays: await file(falseRun), free: await file(strayRun) };
  };
  return { w, rows, players, allListed, view, contract, proofs, doubleOf, againOf, puppetOf, auditOf };
}
