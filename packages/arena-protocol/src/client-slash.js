// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A FALSE CLIENT IS PROVABLE (multiplayer_p2p.md §25B.7, protocol 41, kanban #3983, #3925 step 9). Every /play and /asset answer carries the node's
// signature over (kind, round id or asset hash, SHA-256 of the body, time) - served-sig.js. A signed answer whose body does not hash into the manifest is a
// complete, portable proof, like two signed checkpoints, and slashes the node's bond under the slash-proof tag with its own type byte:
//
//   /play (kind 1)   subject = the round id; the body's hash is none of the manifest's clients[] for the round's game
//   /asset (kind 2)  subject = the asset's hash; the body's hash is another (an asset is named by its bytes)
//
// The body itself is not needed: the node signed its hash. The proof names the round (its contract travels in the fraud proof, encodeFraudProof), so a
// checker reads the game's manifest and the accused's bond from the round's census as for every other kind. Only a round of HOSTING_VERSION (41) or later
// is hosted under this rule: a node signing answers of a lower round's frontend frame is not judged by it.
//
//   evidence  TYPE_CLIENT_SLASH_PROOF, version u16, round id, node key, bond txid, bond vout u32, kind u8, subject, body hash, time u64 (unix s), sig 64 = 240 bytes
import { Writer, Reader } from './encode.js';
import { toHex } from './hash.js';
import { TYPE_CLIENT_SLASH_PROOF, PROTOCOL_VERSION, speaksVersion, HOSTING_VERSION } from './constants.js';
import { servedDigest, parseServedHeader, SERVED_KIND } from './served-sig.js';

export const CLIENT_SLASH_PROOF_BYTES = 240;
/** §25B.7's offence, by the name slash.js lists it under. */
export const FALSE_CLIENT = 'FALSE_CLIENT';
// (csHex, not hex: this module joins the client bundle, which concatenates modules and slash.js has a top-level hex)
const csHex = (b) => toHex(b);

export function encodeClientSlashProof(p) {
  if (p.kind !== SERVED_KIND.PLAY && p.kind !== SERVED_KIND.ASSET) throw new Error('a false-client proof is of a /play or an /asset answer');
  const w = new Writer();
  w.u8(TYPE_CLIENT_SLASH_PROOF); w.u16(PROTOCOL_VERSION);
  w.bytes32(p.roundId); w.bytes32(p.nodePubkey); w.bytes32(p.bondTxid); w.u32(p.bondVout);
  w.u8(p.kind); w.bytes32(p.subject); w.bytes32(p.bodyHash); w.u64(BigInt(p.time)); w.bytes(p.signature, 64);
  return w.finish();
}
export function decodeClientSlashProof(bytes) {
  const r = new Reader(bytes);
  if (r.u8() !== TYPE_CLIENT_SLASH_PROOF) throw new Error('not a false-client slash proof');
  if (!speaksVersion(r.u16())) throw new Error('unknown protocol version');
  const p = { roundId: r.bytes32(), nodePubkey: r.bytes32(), bondTxid: r.bytes32(), bondVout: r.u32(), kind: r.u8(), subject: r.bytes32(), bodyHash: r.bytes32(), time: r.u64(), signature: r.bytes(64) };
  if (r.at !== bytes.length) throw new Error('trailing bytes after the false-client slash proof');
  if (p.kind !== SERVED_KIND.PLAY && p.kind !== SERVED_KIND.ASSET) throw new Error('a false-client proof is of a /play or an /asset answer');
  return p;
}
/** The evidence as readEvidence (slash.js) cuts it: { proof, proofBytes }. */
export function splitClientSlashEvidence(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== CLIENT_SLASH_PROOF_BYTES) throw new Error(`a false-client slash proof is ${CLIENT_SLASH_PROOF_BYTES} bytes`);
  return { proof: decodeClientSlashProof(bytes), proofBytes: bytes };
}

/**
 * THE PROOF FROM WHAT WAS SERVED: the round, the node's header as it came (`header`, "v1 <node> <time> <sig>"), the kind and subject, the body's hash
 * (32 bytes) and the accused's bond as the round's census names it. Throws where the header does not read.
 */
export function clientSlashProofOf({ roundId, header, kind, subject, bodyHash, bondTxid, bondVout }) {
  const h = parseServedHeader(header);
  if (!h) throw new Error('that is not a serving header of the form "v1 <node> <time> <signature>"');
  return encodeClientSlashProof({ roundId, nodePubkey: h.node, bondTxid, bondVout, kind, subject, bodyHash, time: h.time, signature: h.sig });
}

/**
 * DOES THIS PROOF SLASH THIS BOND? Mechanical: a signature and comparisons. `contract` the round the fraud proof carries (its id checked by the reader),
 * `clients` the manifest's clients[] for its game (hex or bytes), `advert` the accused's census advertisement with its bond, `verify` BIP-340.
 * { slashed: false, why } or { slashed: true, offence, bond, proof, why }.
 */
export function slashHoldsOnClient({ proof, contract, clients, advert, verify }) {
  const no = (why) => ({ slashed: false, why });
  if (!proof) return no('no proof');
  if (!contract || !(Number(contract.protocolVersion) >= HOSTING_VERSION)) return no(`a round below protocol 41 is not hosted by its nodes under §25B.7 (this one is ${contract && contract.protocolVersion})`);
  if (typeof verify !== 'function') return no('checking a serving signature needs a verifier, and none was injected');
  let good = false;
  try { good = verify(proof.signature, servedDigest({ kind: proof.kind, subject: proof.subject, bodyHash: proof.bodyHash, time: Number(proof.time) }), proof.nodePubkey) === true; } catch { good = false; }
  if (!good) return no('the serving signature is not the accused node\'s over that answer');
  if (proof.kind === SERVED_KIND.PLAY) {
    if (csHex(proof.subject) !== csHex(proof.roundId)) return no('a /play answer is signed for its round, and this one names another');
    const named = (clients || []).map((c) => (typeof c === 'string' ? c.toLowerCase() : csHex(c)));
    if (!named.length) return no('no manifest clients to hold the body to');
    if (named.includes(csHex(proof.bodyHash))) return no('the body served is a client the manifest names');
  } else if (csHex(proof.bodyHash) === csHex(proof.subject)) return no('the asset served is the bytes its hash names');
  if (!advert || csHex(advert.nodePubkey) !== csHex(proof.nodePubkey)) return no('no advertisement from the accused node to name its bond');
  if (csHex(advert.bondTxid) !== csHex(proof.bondTxid) || advert.bondVout !== proof.bondVout)
    return no(`the proof names bond ${csHex(proof.bondTxid)}:${proof.bondVout} and the node advertised ${csHex(advert.bondTxid)}:${advert.bondVout}`);
  return { slashed: true, offence: FALSE_CLIENT, bond: { txid: proof.bondTxid, vout: proof.bondVout }, proof,
    why: proof.kind === SERVED_KIND.PLAY ? 'the node signed that it served the round\'s client, and the body it signed is no client the manifest names'
      : 'the node signed that it served an asset by its hash, and the body it signed has another hash' };
}
