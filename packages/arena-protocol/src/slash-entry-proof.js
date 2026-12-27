// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A PROOF THAT AN ENTRY STOOD IN A ROUND, for the closing of a slash's escrow (kanban #6134, spec/tla/slash-close/DESIGN.md "Proofs").
//
//   bytes   u8 version (1) | u8 kind | entry contract (u16 length + bytes) | kind 1: u8 length + result body, vec<signed FINAL> | kind 2: u16 length + lock-set certificate
//   id      H(ARENA/v1/SlashEntryProof, round_id | entry_id | run): of what it proves and not of its bytes, so two sets of signatures for one run are one proof.
//           The run is 32 zero bytes where the proof names none (kind 2)
//
// Kind 1: the round's threshold of FINAL signatures on the entry's run, with that run's result. A FINAL names the round, the entry and the run, and the run is the hash of the
// result, so nobody else has to have signed it. Kind 2: the round's lock-set certificate, which names the entry.
import { Reader, Writer } from './encode.js';
import { taggedHash, toHex } from './hash.js';
import { compareBytes } from './bytes.js';
import { decodeEntryContract, entryId as entryIdOf } from './contracts.js';
import { decodePlayerResult } from './result.js';
import { runOf } from './rerun.js';
import { SIGNED_FINAL_SIG_BYTES, decodeFinalSig, finalSigned, splitSignedFinalSig } from './final-sig.js';
import { certifiesLockSet, lockSetCertificateStands } from './lock-set.js';
import { receiptsNeeded } from './threshold.js';
import { windowsOf } from './window.js';

const ENTRY_PROOF_TAG = 'ARENA/v1/SlashEntryProof';
const ENTRY_PROOF_VERSION = 1;
export const PROVEN_BY_FINALS = 1;
export const PROVEN_BY_LOCK_SET = 2;
/** At most a committee's worth of FINALs (9 drawn for 7 seats). */
export const ENTRY_PROOF_MAX_FINALS = 9;
/** The run of a proof that names none. */
export const NO_RUN = new Uint8Array(32);

export function entryProofId({ roundId, entryId, runId = null }) {
  const w = new Writer();
  w.bytes32(roundId); w.bytes32(entryId); w.bytes32(runId ?? NO_RUN);
  return taggedHash(ENTRY_PROOF_TAG, w.finish());
}

/** `entry` the entry contract's bytes; for kind 1 `result` the run's result body and `finals` the signed FINALs on it; for kind 2 `certificate`. */
export function encodeSlashEntryProof({ kind, entry, result, finals, certificate }) {
  const w = new Writer();
  w.u8(ENTRY_PROOF_VERSION); w.u8(kind);
  w.u16(entry.length); w.bytes(entry);
  if (kind === PROVEN_BY_FINALS) {
    if (finals.length > ENTRY_PROOF_MAX_FINALS) throw new Error(`an entry proof carries at most ${ENTRY_PROOF_MAX_FINALS} FINAL signatures`);
    w.u8(result.length); w.bytes(result);
    w.vec([...finals].sort(compareBytes), (f, ww) => ww.bytes(f, SIGNED_FINAL_SIG_BYTES));
  } else if (kind === PROVEN_BY_LOCK_SET) { w.u16(certificate.length); w.bytes(certificate); } else throw new Error(`no entry proof of kind ${kind}`);
  return w.finish();
}

/** Answers { id, kind, roundId, entryId, runId (null where it names none), contract, entry, and what its kind carries }; throws on anything else. */
export function decodeSlashEntryProof(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== ENTRY_PROOF_VERSION) throw new Error('not an entry proof of version 1');
  const kind = r.u8();
  const entry = r.bytes(r.u16()), contract = decodeEntryContract(entry);
  const names = { roundId: contract.roundId, entryId: entryIdOf(contract), runId: null };
  let shown;
  if (kind === PROVEN_BY_FINALS) {
    const result = r.bytes(r.u8()), body = decodePlayerResult(result);
    names.runId = runOf(body);
    shown = { result, body, finals: r.vec((rr) => rr.bytes(SIGNED_FINAL_SIG_BYTES)) };
    if (shown.finals.length > ENTRY_PROOF_MAX_FINALS) throw new Error(`an entry proof carries at most ${ENTRY_PROOF_MAX_FINALS} FINAL signatures`);
  } else if (kind === PROVEN_BY_LOCK_SET) shown = { certificate: r.bytes(r.u16()) };
  else throw new Error(`no entry proof of kind ${kind}`);
  r.end();
  return { id: entryProofId(names), kind, ...names, contract, entry, ...shown };
}

/**
 * DOES THIS PROOF STAND for the round `roundId` of `contract`? `committee` every key drawn for the round, `headToHead` whether its game is one, `verify(sig, msg, key)` BIP-340, injected.
 * A FINAL counts on its signed time alone, as arbiter.js settledEntries counts it: when a seat received it is that seat's word. Answers { ok } or { ok: false, why }.
 */
export function entryProofStands(proof, { roundId, contract, committee, headToHead = false, verify }) {
  if (toHex(proof.roundId) !== toHex(roundId)) return { ok: false, why: 'that entry is of another round' };
  if (proof.kind === PROVEN_BY_FINALS) {
    if (toHex(proof.body.roundId) !== toHex(roundId) || toHex(proof.body.playerPubkey) !== toHex(proof.contract.playerPubkey)) return { ok: false, why: 'that result is another player\'s or another round\'s' };
    let records; try { records = proof.finals.map((bytes) => ({ bytes, seenMs: decodeFinalSig(splitSignedFinalSig(bytes).body).signedAtMs })); } catch (e) { return { ok: false, why: e.message }; }
    const got = finalSigned({ roundId, entryId: proof.entryId, runId: proof.runId, records, committee, slots: contract.settlementSlots, finalAfterMs: windowsOf(contract).finalAfterMs, verify });
    return got.ok ? { ok: true } : { ok: false, why: got.why };
  }
  if (!certifiesLockSet(contract, headToHead)) return { ok: false, why: 'that round certifies no lock set' };
  const got = lockSetCertificateStands(proof.certificate, { roundId, committee, threshold: receiptsNeeded(contract.settlementSlots), entryCloseMs: contract.entryCloseMs, verify });
  if (!got.ok) return { ok: false, why: got.why };
  return got.entries.includes(toHex(proof.entryId)) ? { ok: true } : { ok: false, why: 'the round\'s certificate does not name that entry' };
}
