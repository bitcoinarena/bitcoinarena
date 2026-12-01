// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ROUND'S CLAIM KEY, AND WHY ONE SIGNER NODE'S WORD FOR IT IS NOT ENOUGH.
//
// Section 23.1 step 0 (v4.6.2): "Once selected, the settlement signer nodes run a
// dealerless DKG for this round's threshold key `claim_pk` and each signer node signs
// `(round_id, claim_pk)`. The key is valid only with signatures from >=5 signer nodes
// (`claim_key_attestation_ref`); a client MUST refuse to lock to a key without
// them. Otherwise one signer node could serve its own key and, after the shares are
// released, claim a loser's stake for itself." (F3)
//
// So there are two objects. One signer node's attestation - what it signs. And the
// attested SET - one round, one key, the valid signatures sorted by signer node - whose
// id an entry names, so the attestation a player locked under is pinned in
// the bytes they signed.
//
// "5" is the reference committee's threshold. The round's own is what counts
// (2 of 2 on a test net, 5 of 7 otherwise), read off its settlement slots the
// way every other threshold in this protocol is, never passed in by a caller.
// The curve is not this package's business: `verify(signature, digest, key)` is
// injected, as `authority.js` takes it.
import { Writer, Reader } from './encode.js';
import { taggedHash, toHex } from './hash.js';
import { PROTOCOL_VERSION, speaksVersion, TYPE_CLAIM_KEY_ATTESTATION, TAG } from './constants.js';
import { receiptsNeeded } from './threshold.js';

/** A compressed secp256k1 point, as `groupKeyOf` computes the committee's key. */
export const CLAIM_KEY_BYTES = 33;
export const ATTESTATION_SIGNATURE_BYTES = 64;

const isClaimRound32 = (b) => b instanceof Uint8Array && b.length === 32;
const isClaimKeyPoint = (b) => b instanceof Uint8Array && b.length === CLAIM_KEY_BYTES && (b[0] === 0x02 || b[0] === 0x03);
const claimSignerNodeOrder = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

export function encodeClaimKeyAttestation(a) {
  const w = new Writer();
  w.u8(TYPE_CLAIM_KEY_ATTESTATION);
  w.u16(PROTOCOL_VERSION);
  w.bytes32(a.roundId);
  w.bytes(a.claimPk, CLAIM_KEY_BYTES);
  // WHO SAYS SO is in the signed bytes, so a signature cannot be moved from one
  // signer node's record to another's.
  w.bytes32(a.signerNodePubkey);
  return w.finish();
}

export function decodeClaimKeyAttestation(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CLAIM_KEY_ATTESTATION) throw new Error('not a claim-key attestation');
  const version = r.u16();
  if (!speaksVersion(version)) throw new Error('protocol version ' + version);
  const a = { roundId: r.bytes32(), claimPk: r.bytes(CLAIM_KEY_BYTES), signerNodePubkey: r.bytes32() };
  r.end();
  return a;
}

/** What one signer node signs. */
export const claimKeyAttestationId = (a) =>
  taggedHash(TAG.claimKeyAttestation, encodeClaimKeyAttestation(a));

/**
 * THE ID AN ENTRY NAMES: the round, the key, and the signatures sorted by signer node
 * key - asserted sorted, not sorted here, as every committed list is.
 */
export function claimKeyAttestationRef({ roundId, claimPk, signatures }) {
  const w = new Writer();
  w.bytes32(roundId);
  w.bytes(claimPk, CLAIM_KEY_BYTES);
  w.vec(signatures, (s, ww) => { ww.bytes32(s.signerNodePubkey); ww.bytes(s.signature, ATTESTATION_SIGNATURE_BYTES); },
    { sortedBy: (a, b) => claimSignerNodeOrder(a.signerNodePubkey, b.signerNodePubkey) });
  return taggedHash(TAG.claimKeyAttestationSet, w.finish());
}

/**
 * IS THIS CLAIM KEY THE COMMITTEE'S? Counted over the round's ASSIGNED
 * settlement committee - the roster's answer, not the contract's list - and
 * only once per signer node: a signature from a key that is not assigned, a second one
 * from the same signer node, and one that does not verify all count for nothing.
 */
export function claimKeyIsAttested({ roundId, claimPk, signatures, signerNodes, settlementSlots, verify } = {}) {
  if (!isClaimRound32(roundId)) return { ok: false, why: 'that attestation names no 32-byte round id' };
  if (!isClaimKeyPoint(claimPk)) return { ok: false, why: 'that claim key is not a 33-byte compressed point' };
  if (typeof verify !== 'function') return { ok: false, why: 'checking a claim key needs a verifier, and none was injected' };
  if (!Array.isArray(signerNodes) || !signerNodes.length)
    return { ok: false, why: 'this round has no assigned settlement committee to attest a claim key' };
  let needed;
  try { needed = receiptsNeeded(settlementSlots); } catch (e) { return { ok: false, why: e.message }; }

  const joined = new Set(signerNodes.map(toHex));
  const counted = new Map();
  for (const s of signatures || []) {
    if (!s || !isClaimRound32(s.signerNodePubkey) || !(s.signature instanceof Uint8Array)
      || s.signature.length !== ATTESTATION_SIGNATURE_BYTES) continue;
    const who = toHex(s.signerNodePubkey);
    if (!joined.has(who) || counted.has(who)) continue;
    const digest = claimKeyAttestationId({ roundId, claimPk, signerNodePubkey: s.signerNodePubkey });
    let good = false;
    try { good = !!verify(s.signature, digest, s.signerNodePubkey); } catch { good = false; }
    if (good) counted.set(who, s);
  }

  if (counted.size < needed)
    return {
      ok: false, attested: counted.size, needed,
      why: `${counted.size} of ${signerNodes.length} signer nodes attest this claim key, and this round needs ${needed}: `
        + 'a client does not lock a stake to it',
    };
  const valid = [...counted.values()].sort((a, b) => claimSignerNodeOrder(a.signerNodePubkey, b.signerNodePubkey));
  return { ok: true, attested: counted.size, needed, ref: claimKeyAttestationRef({ roundId, claimPk, signatures: valid }) };
}

/** One signed claim key as a seat's GET /claim-key serves it: 1 type + 2 version + 32 round + 33 key + 32 signer node, then 64 signature bytes. */
export const SIGNED_ATTESTATION_BYTES = 100 + ATTESTATION_SIGNATURE_BYTES;

/**
 * TWO CLAIM KEYS SIGNED FOR ONE ROUND BY ONE SEAT (kanban #4051; CORRECTED by ruling #4055 comment 12407 (6), kanban #4056): a seat may
 * legitimately sign two keys for one round - across the claim key's numbered attempts, with the ABANDON proof that the earlier one is
 * dead - and the attestation's bytes carry no attempt number, so two attestations alone cannot tell that from an equivocation. They are
 * therefore NOT a slashing proof (until the attempt number goes into the attested bytes, a protocol version ruled then). This still checks
 * the pair - same round, same signer, two keys, both signatures valid - and answers { ok: false, doubleSigned: true, proof: false, ... }
 * for it; the attempts' own equivocation (a SIGN after an ABANDON of one attempt) is arena-node dkg-attempts.js attemptEquivocation.
 * `a` and `b` are { attestation (decoded), signature } or the bytes a seat's GET /claim-key serves.
 */
export function claimKeyEquivocation(a, b, { verify } = {}) {
  if (typeof verify !== 'function') return { ok: false, why: 'checking an equivocation needs a verifier, and none was injected' };
  const read = (x) => {
    if (x instanceof Uint8Array) {
      if (x.length !== SIGNED_ATTESTATION_BYTES) throw new Error(`${x.length} bytes is not one signed claim key`);
      const body = x.subarray(0, x.length - ATTESTATION_SIGNATURE_BYTES);
      return { attestation: decodeClaimKeyAttestation(body), signature: x.subarray(body.length) };
    }
    return x;
  };
  let one, two;
  try { one = read(a); two = read(b); } catch (e) { return { ok: false, why: e.message }; }
  if (!one || !two || !one.attestation || !two.attestation) return { ok: false, why: 'two attestations are needed' };
  const [x, y] = [one.attestation, two.attestation];
  if (toHex(x.roundId) !== toHex(y.roundId)) return { ok: false, why: 'the two attestations are for two rounds' };
  if (toHex(x.signerNodePubkey) !== toHex(y.signerNodePubkey)) return { ok: false, why: 'the two attestations are by two signers' };
  if (toHex(x.claimPk) === toHex(y.claimPk)) return { ok: false, why: 'the two attestations name the same claim key' };
  for (const s of [one, two]) {
    let good = false;
    try { good = !!verify(s.signature, claimKeyAttestationId(s.attestation), s.attestation.signerNodePubkey); } catch { good = false; }
    if (!good) return { ok: false, why: 'an attestation does not verify under its signer\'s key' };
  }
  return { ok: false, doubleSigned: true, proof: false, signer: x.signerNodePubkey, roundId: x.roundId, keys: [x.claimPk, y.claimPk],
    why: 'two claim keys signed for one round are no equivocation proof: numbered attempts may sign two with the ABANDON proof (ruling #4055 (6))' };
}
