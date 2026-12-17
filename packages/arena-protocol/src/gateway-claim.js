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
import { taggedHash, fromHex, toHex } from './hash.js';
import { tagAt, tagsAccepted, TAG_PAIRS } from './tag-switch.js';
import { seatingRulesEpochOf } from './constants.js';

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
  if (outs.length) { w.u32(outs.length); for (const o of outs) w.str(o); }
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

/** A claim, signed with `sign(hash32) -> signature64` by the node key `node` (hex). */
export function signGatewayClaim(fields, sign) {
  const c = { node: String(fields.node).toLowerCase(), federationId: String(fields.federationId).toLowerCase(), gatewayUrl: String(fields.gatewayUrl),
    lightningPubkey: String(fields.lightningPubkey).toLowerCase(), capacitySats: String(fields.capacitySats), pegInSats: String(fields.pegInSats), atMs: String(fields.atMs),
    inboundSats: String(fields.inboundSats ?? 0), outboundSats: String(fields.outboundSats ?? 0), lightningAddr: String(fields.lightningAddr || ''),
    outsideInboundSats: String(fields.outsideInboundSats ?? 0), ...(pegInOutpointsOf(fields).length ? { pegInOutpoints: pegInOutpointsOf(fields) } : {}) };
  return { ...c, signature: toHex(sign(gatewayClaimHash(c))) };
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
  if (!/^[0-9a-f]{128}$/.test(c.signature || '')) return { ok: false, why: 'a claim is signed' };
  const tags = tagsAccepted('gatewayClaim', { ms: c.atMs });   // outside the try: with no network named this throws, not "not signed" (kanban #5012)
  let good = false;
  try { good = tags.some((t) => verify(fromHex(c.signature), gatewayClaimHash(c, t), fromHex(c.node))); } catch { good = false; }
  return good ? { ok: true } : { ok: false, why: 'the claim is not signed by its node key' };
}
