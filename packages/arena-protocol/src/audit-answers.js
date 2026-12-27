// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LARGEST ANSWER AN HONEST SEAT GIVES A ROUND AUDITOR (§13A.1, kanban #5525): the bytes of GET /audit-run, /canonical, /receipts and
// /replay/transcript at the widest the protocol lets a round make them, so the auditor can cut an endless body without cutting any answer
// an honest seat can send. Each is derived from the limits it names and the encoders' own sizes, with the framing the endpoint adds (hex and
// JSON for /audit-run, JSON for /replay/transcript). A round whose run length is unknown gets the longest a contract can name (a u16).
import { encodeEntryContract, ENTRY_ITEMS_MAX, ENTRY_DONATION_OUTPOINTS_MAX } from './contracts.js';
import { LOCK_SET_MAX_ENTRIES } from './lock-set.js';
import { SIGNED_RESULT_BYTES, RESULT_FRONT_BYTES, RESULT_SIGNATURE_BYTES } from './result.js';
import { RERUN_HEAD_BYTES, RERUN_SIGNATURE_BYTES } from './rerun.js';
import { SIGNED_FINAL_SIG_BYTES } from './final-sig.js';
import { SIGNED_CHECKPOINT_BYTES } from './checkpoint.js';
import { SIGNED_RECEIPT_BYTES } from './receipt.js';
import { encodeTranscript, RUN_MAX_BATCH_BYTES } from './transcript.js';
import { INPUT_WORDS, TAPE_PRICES } from './batch.js';
import { fromHex } from './hash.js';

const U16_MAX = 0xffff;   // a vec's count and a contract's blockTicks are u16s (encode.js)
const runTicks = (blockTicks) => (Number.isInteger(blockTicks) && blockTicks >= 1 && blockTicks <= U16_MAX ? blockTicks : U16_MAX);
// a run of N input ticks has N + 1 mark ticks: the first mark may sit at the join tick, before any input (first-mark.js), and the last at
// the tick after the final input (round.js nextTick)
const markTicks = (blockTicks) => runTicks(blockTicks) + 1;

// A seat keeps a signer's FINAL on at most two runs of an entry: the first it took while it held no run, and the run it holds (server.js
// takeFinalSig, kanban #1817)
const FINAL_RUNS_PER_SIGNER = 2;
const SIGNED_RESULT_MAX = Math.max(SIGNED_RESULT_BYTES, RESULT_FRONT_BYTES + RESULT_SIGNATURE_BYTES);
const SIGNED_RERUN_MAX = RERUN_HEAD_BYTES + RESULT_FRONT_BYTES + RERUN_SIGNATURE_BYTES;

/** The longest signed record of a /audit-run row that is joined, in hex: four times the widest one written, so a later version's fields pass. */
export const AUDIT_RUN_MAX_RECORD_HEX = 4 * 2 * Math.max(SIGNED_RESULT_MAX, SIGNED_RERUN_MAX, SIGNED_FINAL_SIG_BYTES);

/** The most entries an auditor takes of one seat's /audit-run (round-auditor.js). */
export const AUDIT_RUN_MAX_ENTRIES = 4096;
// one row of /audit-run as server.js writes it, its strings left empty
const auditRunRow = (committee) => {
  const hexes = (n) => Array(n).fill('');
  return JSON.stringify({ id: '', entry: '', results: hexes(committee), reruns: hexes(committee), finals: hexes(FINAL_RUNS_PER_SIGNER * committee) });
};

/** The slowest an honest seat is taken to send a bundle part, in bytes a second (8 Mbit/s): a read of a part may take its ceiling at this
 *  rate beyond the fixed wait every peer read has, so the widest honest part is read whole and a dripping seat is still left. */
export const BUNDLE_MIN_RATE = 1048576;

let entryMax = 0;
/** The widest entry contract the codec writes or reads: every optional tail, the longest item ids, and a donation outpoint for every key of both sets. */
export function entryMaxBytes() {
  if (entryMax) return entryMax;
  const b32 = new Uint8Array(32).fill(1), point = fromHex('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798');
  const outpoint = { txid: b32, outIdx: 0n };
  entryMax = encodeEntryContract({
    roundId: b32, playerPubkey: b32, sessionPubkey: b32, stakeCommitment: b32, stakeMsat: 1n, feeMsat: 0n, donationMsat: 0n, joinTick: 0,
    worldSecret: b32, vssSharesRef: b32, stakePoint: point, feePreimage: b32, stakeLockOutpoint: outpoint, feeLockOutpoint: outpoint,
    claimKeyAttestationRef: b32, donationOutpoints: Array(ENTRY_DONATION_OUTPOINTS_MAX).fill(outpoint),
    commit: b32, federationId: b32, operatorId: b32, frontendPk: point,
    items: Array.from({ length: ENTRY_ITEMS_MAX }, (_, i) => ({ itemId: String.fromCharCode(97 + i).padEnd(32, 'z'), purchaseId: b32, ownerSig: new Uint8Array(64) })),
    reserveOutpoint: outpoint, attempt: 0, copiedRunRule: b32, identityPubkey: b32, identitySig: new Uint8Array(64), bot: true,
  }).length;
  return entryMax;
}

/** A peer's entry is read up to this (ruling 16890, kanban #5848): entryMaxBytes() rounded up to a power of two, so no valid entry is cut. */
export const entryReadBytes = () => 2 ** Math.ceil(Math.log2(entryMaxBytes()));

/**
 * GET /audit-run for a round of `committee` signers: LOCK_SET_MAX_ENTRIES entries, each the widest entry contract with one signed result and one
 * re-run per signer and FINALs on two runs, every record in hex, framed as server.js writes it. The entry count and the donation sets are not
 * the auditor's to know before it reads, so both are at their maximum.
 */
export function auditRunMaxBytes(committee) {
  const entry = auditRunRow(committee).length + 2 * (32 + entryMaxBytes() + committee * (SIGNED_RESULT_MAX + SIGNED_RERUN_MAX + FINAL_RUNS_PER_SIGNER * SIGNED_FINAL_SIG_BYTES));
  return JSON.stringify({ round: '', entries: [] }).length + 2 * 32 + LOCK_SET_MAX_ENTRIES * entry + (LOCK_SET_MAX_ENTRIES - 1) + '\n'.length;
}

/**
 * The most `[ { , :` outside its strings that a /audit-run answer is parsed with (kanban #7530): four times what AUDIT_RUN_MAX_ENTRIES widest
 * rows and their commas hold, so a later version's fields pass. auditRunMaxBytes does not bound what JSON.parse costs, and on narrow rows this
 * count binds before it: at 7 signers, past 16,383 full rows or 45,640 with empty lists.
 */
export const auditRunMaxStructural = (committee) => 4 * AUDIT_RUN_MAX_ENTRIES * (auditRunRow(committee).match(/[[{,:]/g).length + 1);

/** GET /canonical: a signed mark at every mark tick, up to its vec's u16 count, and the stored batches at RUN_MAX_BATCH_BYTES, each framed by its u16 length. */
export function canonicalMaxBytes(blockTicks) {
  const bare = encodeTranscript({ roundId: new Uint8Array(32), entryId: new Uint8Array(32), batches: [], marks: [] }).length;
  return bare + RUN_MAX_BATCH_BYTES + 2 * U16_MAX + Math.min(markTicks(blockTicks), U16_MAX) * SIGNED_CHECKPOINT_BYTES;
}

/** GET /receipts: one receipt from every signer on the mark of every mark tick (a seat holds one mark a tick; the records carry no count). */
export const receiptsMaxBytes = (blockTicks, committee) => markTicks(blockTicks) * committee * SIGNED_RECEIPT_BYTES;

/**
 * GET /replay/transcript, the JSON a live run's inputs are read in when its canonical transcript carries no batches. No protocol rule bounds
 * it: this is OUR derivation of the node's answer (transcript-read.js readTranscript, plus the clock beside it). A seat stores at most one
 * row a tick in each of ticks, liquidations, loads, samples and tapes; each row here is its widest JSON, every number at its batch encoder's
 * widest (a u32 tick, i32 words and prices).
 */
export function replayTranscriptMaxBytes(blockTicks) {
  const tick = 0xffffffff, word = -0x80000000, ms = -Number.MAX_SAFE_INTEGER;
  const lists = (rows) => ({ tapes: rows([tick, ...Array(TAPE_PRICES).fill(word)]), ticks: rows({ tick, words: Array(INPUT_WORDS).fill(word) }),
    liquidations: rows([tick, word]), loads: rows([tick, word, word, word]), samples: rows([tick, word]) });
  const clock = { firstTick: tick, firstMs: ms, lastTick: tick, lastMs: ms };
  const empty = JSON.stringify({ ...lists(() => []), clock }).length;
  const oneTick = JSON.stringify({ ...lists((row) => [row]), clock }).length - empty + Object.keys(lists(() => [])).length;   // and a comma each
  return empty + runTicks(blockTicks) * oneTick;
}
