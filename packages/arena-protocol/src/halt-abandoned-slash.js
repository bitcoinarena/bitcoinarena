// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A GUARDIAN THE HALT PROOF NAMES ABANDONED, SLASHED (spec §23A.5 "How a halt is proven, and what it slashes" step 3; RULED 2026-11-28 on kanban #3901 Q2).
// A federation that lost 2f + 1 signs no record, so no ABANDONED row ever names its absent guardians (abandoned-slash.js reads only rows) and their bonds
// walked free while the liquidation had nothing to pay with. The ruling: a new proof kind, its own type byte, carrying the halt proof instead of a row.
//
//   PROOF  TYPE_HALT_ABANDONED_PROOF, version, federation_id, the accused's node key, bond txid (internal order) + vout, the newest verified record of the
//          federation (signed bytes), the seats' halt observations (encodeHaltObservation || signature 64) and the guardians' own halt observations
//          (encodeGuardianHaltObservation || signature 64). Its id is TAG.slashProof over the bytes, as every slash proof's.
//   STANDS the record stands on the checker's census (the caller's), the observations make a halt proof on the checker's census seats (halt-proof.js:
//          a majority of active seats, never fewer than five, one S, each spanning abandon_blocks), no session after S is known to the checker
//          (`laterSession`), the accused is a guardian of that record whom the proof names ABANDONED (a guardian that answered through the halt never is),
//          the halt height is at or above the network's ABANDONED_SLASH_HEIGHT, and the output is the accused's template-3 bond output left from before the
//          halt height. The output goes into the liquidation escrow like an abandoned slash's. The old AbandonedProof (TYPE_ABANDONED_PROOF) is unchanged.
//   VOID   a recovery before the slash is spent (2f + 1 back, a session after S) voids it: `laterSession` above S refuses it here.
import { Writer, Reader } from './encode.js';
import { taggedHash, toHex } from './hash.js';
import { TAG, TYPE_HALT_ABANDONED_PROOF, PROTOCOL_VERSION, speaksVersion } from './constants.js';
import { encodeHaltObservation, decodeHaltObservation, encodeGuardianHaltObservation, decodeGuardianHaltObservation, haltProof } from './halt-proof.js';
import { outputsLeft, startsByCensusKey } from './abandoned-slash.js';
import { GONE } from './federation-record.js';

const SIG = 64;
const varBytes = (w, b) => { w.u32(b.length); w.bytes(b); };
const readVarBytes = (r) => r.bytes(r.u32());
const signed = (body, signature) => { if (!(signature instanceof Uint8Array) || signature.length !== SIG) throw new Error('a signature is 64 bytes'); return Uint8Array.from([...body, ...signature]); };
const split = (bytes) => ({ body: bytes.subarray(0, bytes.length - SIG), signature: bytes.subarray(bytes.length - SIG) });
const same = (a, b) => toHex(a) === toHex(b);

/** `record` the signed record's bytes; `observations` signed halt observations; `guardianObservations` the guardians' signed ones. */
export function encodeHaltAbandonedProof({ federationId, nodePubkey, txid, vout, record, observations, guardianObservations = [] }) {
  if (!(record instanceof Uint8Array) || !record.length) throw new Error('a halt\'s abandonment proof carries the newest verified record of the federation');
  if (!Array.isArray(observations) || !observations.length) throw new Error('a halt\'s abandonment proof carries the halt observations its halt proof is made of');
  const w = new Writer();
  w.u8(TYPE_HALT_ABANDONED_PROOF); w.u16(PROTOCOL_VERSION);
  w.bytes32(federationId); w.bytes32(nodePubkey); w.bytes32(txid); w.u32(vout);
  varBytes(w, record);
  w.u32(observations.length);
  for (const o of observations) varBytes(w, signed(encodeHaltObservation(o), o.signature));
  w.u32(guardianObservations.length);
  for (const o of guardianObservations) varBytes(w, signed(encodeGuardianHaltObservation(o), o.signature));
  return w.finish();
}
export function decodeHaltAbandonedProof(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_HALT_ABANDONED_PROOF) throw new Error('not a proof of a guardian a halt left abandoned');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const p = { federationId: r.bytes32(), nodePubkey: r.bytes32(), txid: r.bytes32(), vout: r.u32(), record: readVarBytes(r) };
  const n = r.u32(); p.observations = [];
  for (let i = 0; i < n; i++) { const o = split(readVarBytes(r)); p.observations.push({ ...decodeHaltObservation(o.body), signature: o.signature }); }
  const g = r.u32(); p.guardianObservations = [];
  for (let i = 0; i < g; i++) { const o = split(readVarBytes(r)); p.guardianObservations.push({ ...decodeGuardianHaltObservation(o.body), signature: o.signature }); }
  r.end();
  if (!p.record.length || !n) throw new Error('a halt\'s abandonment proof carries its record and its halt observations');
  return p;
}
export const isHaltAbandonedProof = (bytes) => bytes instanceof Uint8Array && bytes[0] === TYPE_HALT_ABANDONED_PROOF;
export const haltAbandonedProofId = (bytes) => taggedHash(TAG.slashProof, bytes);

/**
 * THE RECORD THAT SAYS WHETHER A NODE WAS A GUARDIAN IN A HALT'S WINDOW (kanban #7448): of the records in force from `windowStart` (abandon_blocks before the
 * halt) on, the newest one that lists it, with its departure if it gave notice. A record that merely lacks the node proves nothing: a guardian leaves the
 * list by taking the federation out of its advert, after the halt too. { record }, or { departed: true, why } where only records from before the window
 * list it and the last of them names its departure, or { why } where nothing says.
 */
export function recordOfAccused({ records, nodePubkey, windowStart }) {
  const lists = (r) => (r.guardians || []).find((g) => same(g.nodePubkey, nodePubkey)), h = (r) => Number(r.height);
  const newestFirst = [...records].sort((a, b) => h(b) - h(a));
  const inForce = newestFirst.find((r) => h(r) <= windowStart);
  const listed = newestFirst.filter(lists);
  const record = listed.find((r) => !inForce || h(r) >= h(inForce));
  if (record) return { record };
  if (!listed.length) return { why: 'no record of that federation lists that node as a guardian' };
  const g = lists(listed[0]), left = (listed[0].gone || []).find((x) => same(x.peerKey, g.peerKey) && x.kind === GONE.DEPARTED);
  if (left && Number(left.sinceHeight) < windowStart) return { departed: true, why: `that guardian departed at ${left.sinceHeight}, before the halt's window from ${windowStart}` };
  return { why: `the records in force from ${windowStart} on do not list that node, and none names its departure` };
}

/**
 * MAY THIS OUTPUT BE SLASHED ON THIS HALT, on one checker's own reads. `record` the proof's record, decoded and already held to its threshold on the checker's
 * census; `proof` decoded; `censusSeats` the node keys of the checker's census's active seats; `abandonBlocks`; `laterSession` the highest session the checker
 * knows of from a verified record or a signed attestation (null: none) - one after S voids the halt; `bonds` the checker's census read; `from` the network's
 * ABANDONED_SLASH_HEIGHT; `guardianObservations` the guardians' signed halt observations the CHECKER holds itself (halts.js guardianObservationsOf).
 * `held` the records the CHECKER holds of that federation, by height: who left it before the halt is read from them (recordOfAccused, kanban #7448), a filer does
 * not choose which record says so. Undefined where they do not say whether the accused was a guardian in the halt's window.
 * Answers { verdict, why, output?, halt? }.
 */
export function haltAbandonedSlashStands({ record, proof, verify, censusSeats, abandonBlocks, laterSession = null, bonds, from, guardianObservations = [], held = [] }) {
  if (!same(record.federationId, proof.federationId)) return { verdict: false, why: 'that record is another federation\'s' };
  // BEFORE THE FIRST SIGNATURE (kanban #6725): a proof carries at most what the census seats and the guardians sign, as the door that takes one does (#4827)
  if (proof.observations.length > 2 * (censusSeats || []).length + 8 || (proof.guardianObservations || []).length > 2 * (record.guardians || []).length + 8)
    return { verdict: false, why: 'more halt observations than the census seats and the guardians sign' };
  // THE FILER DOES NOT CHOOSE WHOSE SIGNATURES COUNT (kanban #4605, audit wf20 d0-collusion-halt 1): who is slashed was read from the proof's guardian
  // observations alone, so a filer that left the live guardians' out got the whole federation named ABANDONED. The checker's own verified ones count too:
  // countedGuardianObservations verifies each and keeps the newest per guardian, so adding more can only spare a guardian that really signed.
  const mine = Array.isArray(guardianObservations) ? guardianObservations : [];
  const read = (of) => haltProof(proof.observations, { record: of, censusSeats, abandonBlocks, verify, laterSession, guardianObservations: proof.guardianObservations || [], ownGuardianObservations: mine });
  // the halt's height is the observers', whichever record names the guardians
  let halt = read(record);
  if (!halt.ok) return { verdict: false, why: `no halt proven: ${halt.why}` };
  const of = recordOfAccused({ records: [...held, record], nodePubkey: proof.nodePubkey, windowStart: halt.haltHeight - abandonBlocks });
  if (!of.record) return { verdict: of.departed ? false : undefined, why: of.why, halt };
  if (of.record !== record) { record = of.record; halt = read(record); }
  const seat = record.guardians.find((g) => same(g.nodePubkey, proof.nodePubkey));
  if (!halt.ok) return { verdict: false, why: `no halt proven: ${halt.why}` };
  if (!halt.abandoned.some((k) => same(k, seat.peerKey))) return { verdict: false, why: 'the halt proof does not name that guardian ABANDONED: it answered through the halt, or departed before it', halt };
  if (!Number.isInteger(from) || halt.haltHeight < from) return { verdict: false, why: `a halt at ${halt.haltHeight} is below this network's abandoned-slash height ${from}`, halt };
  const output = outputsLeft(bonds, proof.nodePubkey, halt.haltHeight).find((o) => o.txid === toHex(proof.txid) && o.vout === proof.vout);
  if (!output) return { verdict: false, why: `${toHex(proof.txid).slice(0, 16)}:${proof.vout} is no output of that node left from before the halt at ${halt.haltHeight}`, halt };
  if (!startsByCensusKey(output.template)) return { verdict: false, why: 'that output is no template-3 bond: the census key starts template 3 only', halt };
  return { verdict: true, why: `ABANDONED by the halt proof of session ${halt.session} (halt at ${halt.haltHeight}, ${halt.observers} observers)`, output, halt };
}

/**
 * WHEN A SEAT FILES A HALT'S ABANDONMENT (kanban #3901, measured on the devnet 2026-11-28): the seats' halt proof stood at 14 observers before either live guardian of
 * the halted federation had signed its own halt observation (a guardian signs from abandon_blocks after it first saw the session, on its own pass), so the proof named
 * all four ABANDONED and the census key started the two live guardians' bonds too - and an idle federation whose session had not moved got its seven honest guardians
 * started the same way. Who is slashed is read from the guardians' signatures (#1289), so a seat files only once they have had abandon_blocks more to give them:
 * at a tip of the halt height + 2 x abandon_blocks or later. Local to the filer: the judgement of a proof is unchanged.
 */
export const haltSlashDue = ({ tip, haltHeight, abandonBlocks }) => Number.isInteger(tip) && Number.isInteger(haltHeight) && Number.isInteger(abandonBlocks)
  && tip >= haltHeight + 2 * abandonBlocks;

