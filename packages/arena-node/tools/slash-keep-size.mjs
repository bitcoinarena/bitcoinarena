// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT KEEPS MORE FOR A SLASH, IN ROWS AND BYTES (kanban #6134 step 2, src/slash-keep.js): stores with no slash, one of the largest round (256 entries) and twenty at once, each row
// as long as the real encoders make it and every signature 64 zero bytes. A store's size is its pages after VACUUM, less those of the store without a slash.
//
//   node tools/slash-keep-size.mjs [entries 256] [runs three seats signed that no five FINALs name: 256] [ticks of a run 1800]
// The fraud proof is FRAUD_PROOF bytes long, more than one of a false run has.
import { randomBytes } from 'node:crypto';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { signFinalSig } from '../../arena-protocol/src/final-sig.js';
import { encodeLockSetCertificate, lockSetId, lockSetOf } from '../../arena-protocol/src/lock-set.js';
import { encodePlayerResult } from '../../arena-protocol/src/result.js';
import { runOf } from '../../arena-protocol/src/rerun.js';
import { PROVEN_BY_FINALS, PROVEN_BY_LOCK_SET, decodeSlashEntryProof, encodeSlashEntryProof } from '../../arena-protocol/src/slash-entry-proof.js';
import { encodeSlashEscrowOutputs, encodeSlashPayoutTable, slashEscrowOutputsId, slashPayoutTableId } from '../../arena-protocol/src/slash.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { compareBytes } from '../../arena-protocol/src/bytes.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { slashEntryBytes } from '../src/slash-keep.js';
import { createSlashRelease } from '../src/slash-release-run.js';
import { openStore } from '../src/store.js';
import { tweakPoint } from '../src/curve.js';

const [ENTRIES = 256, RUNS = 256, TICKS = 1800] = process.argv.slice(2).map(Number);
const FRAUD_PROOF = 1024;
const id = () => new Uint8Array(randomBytes(32)), zeros = (n) => new Uint8Array(n), range = (n) => Array.from({ length: n }, (_, i) => i), hex = () => toHex(id());
const G = Uint8Array.from([0x02, ...Buffer.from('79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798', 'hex')]);

/** A seat's store with the tables of slashes in it. */
const store = () => {
  const db = openStore(':memory:');
  createSlashRelease({ key: id(), secret: id(), networkId: NETWORK_ID_REGTEST, clocks: { holdBlocks: 6, returnBlocks: 432, fallbackBlocks: 288 }, db, tweakPoint, tipHeight: async () => 0, entriesAtTip: async () => [], rawTx: async () => null });
  return db;
};
function slash(db) {
  const round = id(), rid = toHex(round), nodes = range(7).map(id), sorted = (list) => list.sort(compareBytes);
  const entries = range(ENTRIES).map(() => { const e = { roundId: round, playerPubkey: id(), sessionPubkey: id(), stakeCommitment: id(), stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n), donationMsat: 0n, joinTick: 0, worldSecret: id(), vssSharesRef: id(), stakePoint: G,
    feePreimage: id(), stakeLockOutpoint: { txid: id(), outIdx: 0n }, feeLockOutpoint: { txid: id(), outIdx: 1n }, claimKeyAttestationRef: id() }; return { e, id: entryId(e) }; });
  const set = lockSetOf({ roundId: round, entries: entries.map((x) => x.id) });
  const certificate = encodeLockSetCertificate({ set, sigs: sorted(nodes.slice(0, 5)).map((key) => ({ key, atMs: 1n, sig: zeros(64) })) });
  const proofs = entries.flatMap(({ e, id: eid }) => {
    const entry = encodeEntryContract(e), result = { roundId: round, playerPubkey: e.playerPubkey, outcome: 'DELIVERED', score: 900, transcriptHash: id(), simCoreHash: id(), nodePubkey: nodes[0] };
    return [encodeSlashEntryProof({ kind: PROVEN_BY_LOCK_SET, entry, certificate }), encodeSlashEntryProof({ kind: PROVEN_BY_FINALS, entry, result: encodePlayerResult(result), finals: nodes.slice(0, 5).map((signerPubkey) => signFinalSig({ roundId: round, entryId: eid, runId: runOf(result), signerPubkey, signedAtMs: 1n }, () => zeros(64))) })];
  });
  const read = proofs.map(decodeSlashEntryProof).filter((p) => p.runId);
  for (const bytes of proofs) db.prepare('INSERT INTO slash_entry_proofs (round, id, bytes, seen_height, handed) VALUES (?, ?, ?, 1, 0)').run(rid, toHex(decodeSlashEntryProof(bytes).id), bytes);
  const start = hex(), proofId = id(), txid = hex(), byId = [...entries].sort((a, b) => compareBytes(a.id, b.id)), pays = byId.map((x) => ({ entryId: x.id, playerPubkey: x.e.playerPubkey, lossMsat: 1000n }));
  const table = { version: 2, networkId: NETWORK_ID_REGTEST, roundId: round, proofId, bondTxid: id(), bondVout: 0, entries: pays, reserves: [], marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 990000n, script: zeros(34), pays: 'escrow' }],
    counted: byId.map((x) => ({ entryId: x.id, runId: id(), read: 'finals' })), unsure: [], proofs: [], settled: true, heldSats: 990000n, holdAll: false };
  const closing = { version: 2, tableId: slashPayoutTableId(table), loadHeight: 1, marginMsat: 0n, marginOff: 'reserves', outputs: [{ value: 980000n, script: zeros(34), pays: 'player_carrier' }],
    closing: { first: null, offence: id(), proofs: sorted(proofs.map((b) => decodeSlashEntryProof(b).id)), missing: [], entries: pays,
      proven: read.map((p) => ({ entryId: p.entryId, runId: p.runId, read: 'finals' })).sort((a, b) => compareBytes(a.entryId, b.entryId)) } };
  for (const p of read) slashEntryBytes(db).keep(rid, p);
  const tableId = toHex(slashPayoutTableId(table)), outputs = encodeSlashEscrowOutputs(closing);
  db.prepare('INSERT INTO slash_holds (start, height, round_id, proof_id, node, bond, seen_ms, census_key, rate, hold_value, hold_script, slash_height, spent_txid, spent_height, spent_table, unspent_height, placed_height) VALUES (?, 1, ?, ?, ?, ?, 1, ?, 2, 1000000, ?, 1, ?, 1, 1, 1, 1)').run(start, rid, toHex(proofId), hex(), `${hex()}:0`, hex(), zeros(34), txid);
  db.prepare('INSERT INTO slash_tables (table_id, bytes) VALUES (?, ?)').run(tableId, encodeSlashPayoutTable(table));
  db.prepare("INSERT INTO slash_confirmed (start, path, table_id, txid, height) VALUES (?, 'release', ?, ?, 1)").run(start, tableId, txid);
  db.prepare("INSERT INTO slash_escrow_chain (table_id, seq, start, escrow_in, value, path, outputs, txid, height) VALUES (?, 0, ?, ?, 990000, 'release', ?, ?, 1)").run(tableId, start, `${txid}:1`, outputs, hex());
  db.prepare("INSERT INTO slash_escrow_props (escrow, outputs_id, table_id, start, path, load_height, outputs, txid, made_ms) VALUES (?, ?, ?, ?, 'release', 1, ?, ?, 1)").run(`${txid}:1`, toHex(slashEscrowOutputsId(closing)), tableId, start, outputs, hex());
  db.prepare('INSERT INTO relayed (hash, bytes, seen_ms, round_id) VALUES (?, ?, 0, ?)').run(proofId, zeros(FRAUD_PROOF), round);
  return { round, rid, start, proofId, entries };
}
const transcript = (db, { round, entries }) => {
  db.exec('PRAGMA foreign_keys = OFF; BEGIN');
  for (const { id: eid } of entries.slice(0, RUNS)) for (const t of range(TICKS)) db.prepare('INSERT INTO ticks (round_id, entry_id, tick, words) VALUES (?, ?, ?, ?)').run(round, eid, t, zeros(8));
  db.exec('COMMIT');
};
const bytesOf = (db) => { db.exec('VACUUM'); return db.prepare('PRAGMA page_count').get().page_count * db.prepare('PRAGMA page_size').get().page_size; };
const TABLES = ['slash_holds', 'slash_entry_proofs', 'slash_entry_bytes', 'slash_tables', 'slash_confirmed', 'slash_escrow_chain', 'slash_escrow_props', 'slash_ended', 'relayed', 'ticks'];
const base = bytesOf(store());
const say = (name, db) => console.log(`${name}: ${((bytesOf(db) - base) / 1024).toFixed(0)} KiB; ${TABLES.map((t) => [t, db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n]).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', ') || 'no row'}`);

say('no slash', store());
for (const n of [1, 20]) {
  const db = store(), made = range(n).map(() => slash(db));
  say(`${n} of ${ENTRIES} entries, open`, db);
  for (const s of made) transcript(db, s);
  say(`  and ${Math.min(RUNS, ENTRIES)} transcripts of ${TICKS} ticks each`, db);
  db.exec('DELETE FROM ticks; DELETE FROM slash_entry_proofs; INSERT INTO slash_ended (start, height, round_id, proof_id, node) SELECT start, height, round_id, proof_id, node FROM slash_holds; DELETE FROM slash_holds');
  say('  over: what stays for good', db);
}
