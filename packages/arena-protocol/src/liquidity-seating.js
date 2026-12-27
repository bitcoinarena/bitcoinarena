// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LIQUIDITY SEATING OF AN EPOCH, SIGNED BY THE GUARDIANS (spec §23A.10): each guardian lists the liquidity providers
// of its federation - a channel of at least L to one of its custody nodes, free balance at or above the deposit minimum - with their
// weights, and signs it; a seating stands when at least the federation's threshold of its seated guardians signed the same list for
// the same epoch. A 2026.0.16 round's settlement pays the liquidity quarter only from a standing seating, by its weights.
// THE WEIGHTS ARE FLOORED TO L (100,000 sat testnet4, 250,000 mainnet) here: free balances move by the minute, and guardians reading a
// few minutes apart must still sign the same list to reach the threshold.
import { Writer } from './encode.js';
import { taggedHash, fromHex, toHex } from './hash.js';
import { liquidityWeight, LIQUIDITY_TERMS } from './liquidity.js';
import { tagAt, tagsAccepted, TAG_PAIRS } from './tag-switch.js';
import { GATEWAY_EPOCH_BLOCKS } from './gateway-seats.js';
import { networkOf } from './constants.js';

export const LIQUIDITY_SEATING_TAG = TAG_PAIRS.liquiditySeating[0];   // the tag before the switch (tag-switch.js, kanban #525)

/**
 * HOW LONG A GUARDIAN HOLDS ITS SIGNATURE BACK (ruling #6983 1): while a provider of the previous epoch's list has not answered, until this
 * height - the last block of `epoch`, (epoch + 1) x 144 - 1, and 36 blocks. From it on the guardian signs with what it holds.
 */
export const LIQUIDITY_HOLD_BLOCKS = 36;
export const liquidityHoldUntil = (epoch) => (epoch + 1) * GATEWAY_EPOCH_BLOCKS - 1 + LIQUIDITY_HOLD_BLOCKS;
/**
 * THE LAST HEIGHT A GUARDIAN TAKES A PROVIDER'S OWN ANSWER AT (ruling 19305 3): the 6 blocks after it are for the guardians to pull from each other what each
 * held by then, so an honest guardian brings nothing new in just before they sign. A provider that first answers later is absent this epoch.
 */
export const LIQUIDITY_PULL_BLOCKS = 6;
export const liquidityAnswersUntil = (epoch) => liquidityHoldUntil(epoch) - LIQUIDITY_PULL_BLOCKS;

/**
 * THE FIRST EPOCH A LIST NAMES A NODE ONCE (§23A.10: one share by its weight; kanban #6982). The census has one row per bond output and a guardian takes one claim a row, so a node of four
 * bonds stood four times on the list and was paid four shares of the liquidity quarter. A list belongs to an epoch: every guardian applies the rule by the epoch it signs, never by its
 * build or the clock (as SEATING_RULES_EPOCH), on the federation's own network. Below the point a list is one row a census row, the bytes an older guardian signs, so guardians of both builds
 * agree there; from it on they agree only when every seated guardian runs this. A list's epoch is the last whole one when it is signed (seatingEpochAt: height / 144 - 1), so the list of
 * epoch E is signed from height (E + 1) x 144 and pays the rounds whose census is in that day. testnet4: 1176, signed from height 169488 - every seated guardian runs this before height
 * 169056, else the number is raised before the tree is rolled, never after. mainnet: from its first epoch. null: never.
 */
export const LIQUIDITY_ONCE_EPOCH = Object.freeze({ regtest: 0, devnet: 0, testnet4: 1176, mainnet: 0 });
let oncePoints = LIQUIDITY_ONCE_EPOCH;
/** A test's own points; none goes back to the ones above. */
export function setLiquidityOnceForTests(points) { oncePoints = points || LIQUIDITY_ONCE_EPOCH; }
/** Does a list of `epoch` on `network` (networkOf's name; null: a network not known here) name a node once? */
export function liquidityOnceAt(network, epoch) {
  const at = Object.prototype.hasOwnProperty.call(oncePoints, String(network)) ? oncePoints[network] : null;
  return at !== null && Number.isInteger(epoch) && epoch >= at;
}

const norm = (providers) => [...providers].map((p) => ({ node: String(p.node).toLowerCase(), weight: String(p.weight) })).sort((a, b) => (a.node < b.node ? -1 : 1));

/** The 32 bytes a seating's signatures cover: the federation, the epoch, the providers (node keys, sorted) with their weights. */
export function liquiditySeatingHash({ federationId, epoch, providers }, tag = tagAt('liquiditySeating', { epoch })) {
  const w = new Writer();
  w.bytes32(fromHex(federationId)); w.u32(epoch);
  w.vec(norm(providers), (p, ww) => { ww.bytes32(fromHex(p.node)); ww.u64(BigInt(p.weight)); });
  return taggedHash(tag, w.finish());
}

/** One guardian's signature on a seating. */
export function signLiquiditySeating(seating, guardianNode, sign) {
  const s = { federationId: seating.federationId.toLowerCase(), epoch: seating.epoch, providers: norm(seating.providers) };
  return { ...s, guardian: String(guardianNode).toLowerCase(), signature: toHex(sign(liquiditySeatingHash(s))) };
}

/**
 * A guardian's list from the providers' claims (checked) and its federation's custody nodes' LND keys: every provider with a channel of
 * at least L to one of them and a weight above 0 (its free balance at or above the deposit minimum), its weight floored to L.
 */
export function liquiditySeatingFrom({ claims, federationLnKeys, network = 'testnet4', proven = null, epoch = null, networkId = null }) {
  const L = LIQUIDITY_TERMS[network].channelSats, keys = new Set(federationLnKeys);
  // `proven` (Map node -> sats, provenFreeSats): the free balance this guardian's chain confirms; without it, the claimed one
  const free = (c) => (proven ? (proven.get(c.node) || 0n) : BigInt(c.freeSats));
  // ONE ROW A NODE from LIQUIDITY_ONCE_EPOCH (above), for the list of `epoch` of the federation on `networkId`
  const each = liquidityOnceAt(networkOf(networkId), epoch) ? [...new Map(claims.map((c) => [c.node, c])).values()] : claims;
  return each.filter((c) => c.channels.some((x) => keys.has(x.peer) && BigInt(x.capacitySats) >= L))
    .map((c) => ({ node: c.node, weight: (liquidityWeight(c, federationLnKeys, network, free(c)) / L) * L }))
    .filter((p) => p.weight > 0n);
}

/** Whether signed seatings make one that stands: the list signed by the most seated guardians, if at least the threshold. */
export function standingLiquiditySeating({ signed = [], federationId, epoch, seated, threshold, verify }) {
  const allowed = new Set((seated || []).map((k) => String(k).toLowerCase()));
  const byBody = new Map();
  for (const s of signed) {
    if (!s || String(s.federationId).toLowerCase() !== String(federationId).toLowerCase() || s.epoch !== epoch || !allowed.has(String(s.guardian).toLowerCase())) continue;
    const tags = tagsAccepted('liquiditySeating', { epoch: s.epoch });   // outside the try: with no network named this throws, not "not signed" (kanban #5012)
    let good = false;
    try { good = tags.some((t) => verify(fromHex(s.signature), liquiditySeatingHash(s, t), fromHex(s.guardian))); } catch { good = false; }
    if (!good) continue;
    // kanban #4320 (audit #4138 n90-crypto-census-1): fromHex reads '+a' as 0x0a, so a copy with a re-spelled node key kept the honest
    // signatures and stood under a key no fee table finds (its tie-break string sorted first). A list is grouped and named by the bytes its
    // signatures cover: each node key as the 64 hex of its 32 bytes, each weight as the decimal of its u64.
    let providers;
    try { providers = norm(s.providers).map((p) => ({ node: toHex(fromHex(p.node)), weight: String(BigInt(p.weight)) })).sort((a, b) => (a.node < b.node ? -1 : 1)); } catch { continue; }
    if (!providers.every((p) => /^[0-9a-f]{64}$/.test(p.node))) continue;
    const key = providers.map((p) => `${p.node}:${p.weight}`).join(',');
    const row = byBody.get(key) || { providers, signers: new Set() };
    row.signers.add(String(s.guardian).toLowerCase());
    byBody.set(key, row);
  }
  // the most signers; a tie broken by the list's bytes, never by the order the signatures were read in (kanban #2640)
  const best = [...byBody.entries()].sort(([ka, a], [kb, b]) => b.signers.size - a.signers.size || (ka < kb ? -1 : ka > kb ? 1 : 0)).map(([, row]) => row)[0];
  if (!best || best.signers.size < threshold) return { ok: false, signers: best ? best.signers.size : 0, why: `no liquidity seating for epoch ${epoch} is signed by ${threshold} of the seated guardians` };
  return { ok: true, seating: { federationId: String(federationId).toLowerCase(), epoch, providers: best.providers }, signers: best.signers.size };
}
