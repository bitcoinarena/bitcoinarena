// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE STANDS FOR A GATEWAY SEAT (spec §23A.9): its gateway claim, signed by its node key - which federation, where its
// gateway answers (its public address /gateway/), its Lightning node key, the public channel capacity and peg-in it states, when. Its
// seat serves it (GET /gateway-claim); the federation's guardians read it, probe the gateway it names, and rank the claims (gateway-
// seats.js). What a guardian can check itself it checks (the signature, the node being seated, the gateway serving the federation);
// capacity and peg-in are stated here and stand only while the gateway's routed volume does not contradict them.
// INBOUND AND OUTBOUND APART (2026-10-18, on the installer's LND: "Does the [LND] we setup have incoming liquidity?" - it had none):
// a deposit reaches the federation through the gateway's INBOUND liquidity, a payout leaves through its OUTBOUND, so a claim states
// both (the remote and the local balance of its public channels), and the address its LND takes peer connections at (host:port,
// empty when it takes none) - the federation's channel ring (custody-agent.js) dials it. outsideInboundSats: the inbound from peers OUTSIDE
// the federation ("only connected between them with nothing outside it's no good") - the part a seat's deposit minimum counts.
import { Writer } from './encode.js';
import { taggedHash, fromHex, toHex, sha256 } from './hash.js';
import { utf8Encode } from './utf8.js';
import { tagAt, tagsAccepted, TAG_PAIRS } from './tag-switch.js';
import { seatingRulesEpochOf, runsHeldFixes } from './constants.js';

export const GATEWAY_CLAIM_TAG = TAG_PAIRS.gatewayClaim[0];   // the tag before the switch (tag-switch.js, kanban #525)

/** The 32 bytes a claim's signature covers - under the tag of its atMs, or `tag`. */
export function gatewayClaimHash(c, tag = tagAt('gatewayClaim', { ms: c.atMs })) {
  const w = new Writer();
  w.bytes32(fromHex(c.node)); w.bytes32(fromHex(c.federationId));
  w.str(String(c.gatewayUrl)); w.bytes(fromHex(c.lightningPubkey), 33);
  w.u64(BigInt(c.capacitySats)); w.u64(BigInt(c.pegInSats)); w.u64(BigInt(c.atMs));
  w.u64(BigInt(c.inboundSats)); w.u64(BigInt(c.outboundSats)); w.str(String(c.lightningAddr || '')); w.u64(BigInt(c.outsideInboundSats || 0));
  // ITS PEG-IN OUTPOINTS, WHEN IT NAMES ANY (spec §23A.3a "What counts as the peg-in"; kanban #559/#543): signed with the rest; a claim that
  // names none hashes as before, so the claims already out keep their signatures
  const outs = pegInOutpointsOf(c);
  // ITS LIGHTNING-KEY PROOF, WHEN IT CARRIES ONE (kanban #3739): signed with the rest, after the outpoints (their count written even when
  // it is 0, so the two never read as each other); a claim without one hashes as before
  const proof = lightningProofOf(c);
  if (outs.length || proof) { w.u32(outs.length); for (const o of outs) w.str(o); }
  if (proof) w.str(proof);
  return taggedHash(tag, w.finish());
}

/**
 * A claim's peg-in outpoints as the claim names them, sorted and once each ([] when it names none): `txid:vout` as an explorer prints them,
 * from the rules epoch `txid:vout@height` (§23A.3a, kanban #999/#1026). The items are signed as they stand, so a claim naming no heights
 * hashes as before. A seat of a release before heights refuses a claim that names one, so a gateway names them only once its network has
 * a rules epoch (pegInItemsWithHeights).
 */
export function pegInOutpointsOf(c) {
  const list = Array.isArray(c && c.pegInOutpoints) ? c.pegInOutpoints.map((x) => String(x).toLowerCase()) : [];
  return [...new Set(list.filter((x) => /^[0-9a-f]{64}:\d{1,6}(@\d{1,8})?$/.test(x)))].sort();
}

/** One claimed item apart: { outpoint: 'txid:vout', height: a number, or null when it names none }. */
export function pegInItem(item) {
  const [outpoint, at] = String(item).split('@');
  return { outpoint, height: at === undefined ? null : Number(at) };
}

/** Whether a peg-in confirmed at `height` is at most `maxAge` blocks old at `epochStart`, the first height of the epoch being seated. */
export const pegInAgeStands = ({ height, epochStart, maxAge }) => Number.isInteger(height) && Number.isInteger(maxAge) && epochStart - height <= maxAge;

/**
 * THE ITEMS A GATEWAY SIGNS, on `network`: with no rules epoch named there, bare outpoints (a seat of an older release refuses any other
 * form, and the whole claim with it). Once one is named, each with its height, read from its confirmations in the gateway's own chain view
 * (`confirmationsOf(outpoint)` -> a number, or null for one it cannot read): an unspent coin needs no index. An outpoint it cannot read
 * stays bare, and counts nothing.
 */
export async function pegInItemsWithHeights({ items, network, tip, confirmationsOf }) {
  const parts = items.map(pegInItem);
  if (seatingRulesEpochOf(network) === null) return parts.map((p) => p.outpoint);
  const out = [];
  for (const p of parts) {
    if (p.height !== null) { out.push(`${p.outpoint}@${p.height}`); continue; }
    let conf = null; try { conf = confirmationsOf ? await confirmationsOf(p.outpoint) : null; } catch { conf = null; }
    out.push(Number.isInteger(conf) && conf > 0 && Number.isInteger(tip) ? `${p.outpoint}@${tip - conf + 1}` : p.outpoint);
  }
  return out;
}

// THE GATEWAY IS THE NODE'S BECAUSE ITS LIGHTNING KEY SAYS SO (spec §23A.9 "The Lightning-key proof", kanban #3739; owner ruling
// 2026-11-25). A claim's gatewayUrl and lightningPubkey are the node's own word, so a seated guardian could sign a claim naming an
// honest operator's gateway and, probed first, take its seat, volume and fee share (#2422 held a gateway for the first node that named
// it). The proof ties the gateway to one node key: the gateway's Lightning node key signs (claiming node key, federation id, gateway URL)
// in LND's signmessage format (POST /v1/signmessage - the custody agent asks its own LND, which holds that key). A guardian checks it
// against claim.lightningPubkey, and checks that the gateway's routing_info answers that same Lightning key.
export const GATEWAY_LN_PROOF_TAG = 'ARENA/v1/GATEWAY_LN_PROOF';
/** The message the gateway's Lightning key signs for a claim of `node` in `federationId` at `gatewayUrl`. */
export const gatewayLnProofMessage = (node, federationId, gatewayUrl) =>
  `${GATEWAY_LN_PROOF_TAG}:${String(node).toLowerCase()}:${String(federationId).toLowerCase()}:${String(gatewayUrl)}`;
/** The digest LND's signmessage signs with the node key: sha256d("Lightning Signed Message:" || message), no length prefixes. */
export const lightningMessageDigest = (message) => sha256(sha256(utf8Encode(`Lightning Signed Message:${message}`)));
const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';
/** zbase32 (LND's signature encoding) of `bytes`. */
export function zbase32Encode(bytes) {
  let out = '', acc = 0, bits = 0;
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out += ZBASE32[(acc >> bits) & 31]; } acc &= (1 << bits) - 1; }
  if (bits > 0) out += ZBASE32[(acc << (5 - bits)) & 31];
  return out;
}
/** The bytes of a zbase32 string, or null when it is not one. */
export function zbase32Decode(s) {
  const out = []; let acc = 0, bits = 0;
  for (const ch of String(s)) { const v = ZBASE32.indexOf(ch); if (v < 0) return null; acc = (acc << 5) | v; bits += 5; if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); } acc &= (1 << bits) - 1; }
  return Uint8Array.from(out);
}
/** A claim's Lightning-key proof (the zbase32 string LND answers), or '' when it carries none. */
export const lightningProofOf = (c) => (c && typeof c.lightningProof === 'string' ? c.lightningProof : '');
/**
 * Whether `signature` (LND signmessage: zbase32 of the 65-byte compact form - header 27..34, r, s) on `message` is by the Lightning
 * key `pubkey` (33-byte hex). `recover(sig64, recoveryBit, digest32) -> 33-byte compressed key` (the caller's secp256k1).
 */
export function lightningSigned({ pubkey, message, signature, recover }) {
  const sig = zbase32Decode(signature);
  if (!sig || sig.length !== 65 || sig[0] < 27 || sig[0] > 34) return false;
  let key; try { key = recover(sig.slice(1), (sig[0] - 27) & 3, lightningMessageDigest(message)); } catch { return false; }
  return !!key && toHex(key) === String(pubkey).toLowerCase();
}
/** Whether claim `c` carries a good proof: its lightningPubkey signed (c.node, c.federationId, c.gatewayUrl). Answers { ok, why }. */
export function checkGatewayLnProof(c, recover) {
  const proof = lightningProofOf(c);
  if (!proof) return { ok: false, why: 'the claim carries no Lightning-key proof' };
  return lightningSigned({ pubkey: c.lightningPubkey, message: gatewayLnProofMessage(c.node, c.federationId, c.gatewayUrl), signature: proof, recover })
    ? { ok: true } : { ok: false, why: 'the claim\'s Lightning-key proof is not by its Lightning key for this node, federation and gateway' };
}
// WHEN THE PROOF IS REQUIRED, ON 2.0 (kanban #5109, RULED 2026-12-14 comment 14897): a gateway-seating rule of protocol 42 (constants.js
// HELD_FIXES_VERSION). A seating of an epoch is judged under it when 42 is the version in force (version-in-force.js: the nodes listing it
// meet the census minimum and hold 80 % of the bonded capital) at the census height of the epoch's first block: from then a claim without a
// good proof counts for nothing, a claim that proves its gateway takes it from a holder that does not, and the gateway's routing_info must
// answer the claim's Lightning key. Before that, the seating is today's - the first-come rule (kanban #2422) - and a claim that carries a
// proof is accepted (its proof is signed with the rest), not required. No height or date is compiled in (§27A.10 point 4).
/** Whether a gateway seating judged where `versionInForce` is the version in force at its epoch's first block requires the proof. */
export const gatewayLnProofRequiredAt = (versionInForce) => runsHeldFixes(versionInForce);

// 1.9 HISTORY (kanban #3739 on the 1.9 line, owner ruling 2026-11-25: a grace period, then a height per network): carried byte for byte as
// 1.9 ships it, listed in no-compiled-switch-3929 as history, and read by no 2.0 seating (gateway-watch.js reads gatewayLnProofRequiredAt).
// On 1.9: before the cut-over a claim without a good proof still counts as before (a gateway it names held first-come, kanban #2422) - but a
// claim that proves the gateway takes it from one that does not; from it, a claim without a good proof counts for nothing. A block height per
// network, the first block of a gateway epoch (144), so every guardian judges a whole epoch by one rule (like TAG_SWITCH, tag-switch.js).
export const GATEWAY_LN_PROOF_FROM = Object.freeze({ mainnet: 0, testnet4: 169488, regtest: 0 });
/** 1.9's rule: whether a claim must carry a good proof at height `height` on `network` (a network not named: required). Not read on 2.0. */
export const gatewayLnProofRequired = (network, height, from = GATEWAY_LN_PROOF_FROM) => {
  const h = Object.prototype.hasOwnProperty.call(from, network) ? from[network] : 0;
  return Number(height) >= h;
};

/** A claim, signed with `sign(hash32) -> signature64` by the node key `node` (hex). */
export function signGatewayClaim(fields, sign) {
  const c = { node: String(fields.node).toLowerCase(), federationId: String(fields.federationId).toLowerCase(), gatewayUrl: String(fields.gatewayUrl),
    lightningPubkey: String(fields.lightningPubkey).toLowerCase(), capacitySats: String(fields.capacitySats), pegInSats: String(fields.pegInSats), atMs: String(fields.atMs),
    inboundSats: String(fields.inboundSats ?? 0), outboundSats: String(fields.outboundSats ?? 0), lightningAddr: String(fields.lightningAddr || ''),
    outsideInboundSats: String(fields.outsideInboundSats ?? 0), ...(pegInOutpointsOf(fields).length ? { pegInOutpoints: pegInOutpointsOf(fields) } : {}),
    ...(lightningProofOf(fields) ? { lightningProof: lightningProofOf(fields) } : {}) };
  return { ...c, signature: toHex(sign(gatewayClaimHash(c))) };
}

/**
 * A CLAIM AS A SEAT KEEPS IT (kanban #6987, as liquidity.js bareLiquidityClaim): its signed fields, and null for one of another shape or over
 * GATEWAY_CLAIM_BYTES - a real one is about 1 KB, and one naming the most peg-ins the claim tool reads (200) about 16 KB. `beside`: with the two
 * things a node serves beside its signed fields - the held lock (§23A.3a, held-read.js withHeldLock), which the guardians' reads in it prove, and the
 * peg-ins still confirming (`pending`, kanban #552), at most PENDING_PEG_INS of them. One that is malformed or takes the claim over the size is left out;
 * the claim stands.
 */
export const GATEWAY_CLAIM_BYTES = 65536;
const CLAIM_TEXTS = ['node', 'federationId', 'gatewayUrl', 'lightningPubkey', 'capacitySats', 'pegInSats', 'atMs', 'inboundSats', 'outboundSats', 'lightningAddr', 'outsideInboundSats', 'lightningProof', 'signature'];
export const PENDING_PEG_INS = 200;
// THE HELD LOCK'S NAMED FIELDS ARE EACH A TEXT OR A NUMBER (kanban #6726): the claim's signature does not cover it, and the ranking reads its fields as text.
// One of another type: no held lock. A read with one is no read, and keeps its place in the list (heldLockCounted reads the first ones only)
const HELD_TEXTS = ['federationId', 'epoch', 'outpoint', 'contractId', 'amountMsat'], READ_TEXTS = [...HELD_TEXTS, 'gateway', 'blocksLeft', 'tipHeight', 'guardian', 'signature'];
const plainIn = (x, names) => !!x && typeof x === 'object' && names.every((k) => x[k] === undefined || typeof x[k] === 'string' || typeof x[k] === 'number');
const bareHeldLock = (h) => (plainIn(h, HELD_TEXTS) && Array.isArray(h.reads) ? { ...h, reads: h.reads.map((r) => (plainIn(r, READ_TEXTS) ? r : null)) } : null);
export function bareGatewayClaim(c, { beside = false } = {}) {
  if (!c || typeof c !== 'object') return null;
  try {
    const out = {}, text = (v, k) => { if (typeof v !== 'string' && typeof v !== 'number') throw new Error(`${k} is no text`); return v; };
    for (const k of CLAIM_TEXTS) if (c[k] !== undefined) out[k] = text(c[k], k);
    if (c.pegInOutpoints !== undefined) { if (!Array.isArray(c.pegInOutpoints)) return null; out.pegInOutpoints = c.pegInOutpoints.map((x) => text(x, 'an outpoint')); }
    if (JSON.stringify(out).length > GATEWAY_CLAIM_BYTES) return null;
    if (!beside) return out;
    const also = (k, make) => { try { const v = make(); if (v && JSON.stringify({ ...out, [k]: v }).length <= GATEWAY_CLAIM_BYTES) out[k] = v; } catch { /* left out */ } };
    also('heldLock', () => bareHeldLock(c.heldLock));
    also('pending', () => {
      if (!c.pending || !Array.isArray(c.pending.pegIns)) return null;
      return { pegIns: c.pending.pegIns.slice(0, PENDING_PEG_INS).map((p) => {
        // a txid typed in capitals is the same transaction (kanban #6988): one refused here left the whole list out
        if (!/^[0-9a-f]{64}$/i.test(text(p.txid, 'txid')) || !Number.isInteger(p.vout) || p.vout < 0) throw new Error('no outpoint');
        return { txid: String(p.txid).toLowerCase(), vout: p.vout, ...Object.fromEntries(['sats', 'confirmations', 'finality'].filter((k) => p[k] !== undefined).map((k) => [k, p[k] === null ? null : text(p[k], k)])) };
      }) };
    });
    return out;
  } catch { return null; }
}

/** Whether `c` is a well-formed claim signed by its node. `verify(sig, hash, key)`. Answers { ok, why }. */
export function checkGatewayClaim(c, verify) {
  if (!c || !/^[0-9a-f]{64}$/.test(c.node || '') || !/^[0-9a-f]{64}$/.test(c.federationId || '')) return { ok: false, why: 'a claim names a node key and a federation id' };
  if (!/^https?:\/\/\S+\/$/.test(c.gatewayUrl || '')) return { ok: false, why: 'a claim names its gateway\'s address, ending in /' };
  if (!/^0[23][0-9a-f]{64}$/.test(c.lightningPubkey || '')) return { ok: false, why: 'a claim names its Lightning node key' };
  if (!/^(|([a-z0-9-]+\.)*[a-z0-9-]+:\d{1,5}|\[[0-9a-f:]+\]:\d{1,5})$/i.test(String(c.lightningAddr ?? ''))) return { ok: false, why: 'a claim\'s Lightning address is host:port, or empty' };
  for (const k of ['capacitySats', 'pegInSats', 'atMs', 'inboundSats', 'outboundSats', 'outsideInboundSats']) if (!/^\d+$/.test(String(c[k] || ''))) return { ok: false, why: `a claim's ${k} is a whole number` };
  if (c.pegInOutpoints !== undefined && (!Array.isArray(c.pegInOutpoints) || pegInOutpointsOf(c).length !== c.pegInOutpoints.length
    || new Set(pegInOutpointsOf(c).map((x) => pegInItem(x).outpoint)).size !== c.pegInOutpoints.length))
    return { ok: false, why: 'a claim\'s peg-in outpoints are txid:vout or txid:vout@height, each outpoint once' };
  if (c.lightningProof !== undefined && (typeof c.lightningProof !== 'string' || !/^[ybndrfg8ejkmcpqxot1uwisza345h769]{1,200}$/.test(c.lightningProof)))
    return { ok: false, why: 'a claim\'s Lightning-key proof is LND\'s signmessage answer (zbase32)' };
  if (!/^[0-9a-f]{128}$/.test(c.signature || '')) return { ok: false, why: 'a claim is signed' };
  const tags = tagsAccepted('gatewayClaim', { ms: c.atMs });   // outside the try: with no network named this throws, not "not signed" (kanban #5012)
  let good = false;
  try { good = tags.some((t) => verify(fromHex(c.signature), gatewayClaimHash(c, t), fromHex(c.node))); } catch { good = false; }
  return good ? { ok: true } : { ok: false, why: 'the claim is not signed by its node key' };
}
