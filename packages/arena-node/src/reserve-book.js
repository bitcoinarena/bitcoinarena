// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PROTOCOL RESERVES' BOOK (§27A.9.22026-10-16: "Every node serves GET /reserves: the total
// held, by federation, the last rounds' payments in ... all from its own store, as /donations is"). A version-11 entry's reserve
// output is checked and kept as a row (donation_outputs, under the federation's reserve key) only by the signer nodes its lock
// is handed to; every other seat learns it from them and KEEPS IT ONLY ONCE ITS OWN FEDERATION PORT SAYS SO - the federation
// holds, at that outpoint, the payout contract to that reserve key for exactly that amount (the check /lock makes). So each
// seat's figures are its own store's, and every seat that reaches the federation comes to the same total.
//
//   reserveFigures(rows, ...)     one federation's held total, entry count and the last payments in, newest first
//   verifyPeerReserveRow(...)     a row another seat listed, checked with the federation: the row to keep, or why not
import { donationContractFields } from './stake-lock-signer-node.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

/** The payments in that GET /reserves lists per federation (all of them with ?all=1). */
export const RESERVES_LAST = 50;
/** A reserve row a slash paid in carries this in its `item` (a reserve row of a purchase carries the item's name). */
export const SLASH_ITEM = 'slash';
/**
 * ... and at most this many, the newest, with ?all=1 (kanban #3949): the held total counts every unspent row, but the list stays
 * within what a seat reads of another's answer (PEER_STATE_ANSWER_MAX_BYTES) - before, the rows were cut at the OLDEST 5000 under the list.
 */
export const RESERVES_ALL_LISTED = 5000;

const isHex = (s, n) => typeof s === 'string' && s.length === n * 2 && /^[0-9a-f]+$/.test(s);

/**
 * ONE FEDERATION'S RESERVES from its rows (round.donationsFor(reserve key), oldest first): { heldMsat, entries, paidIn } - the
 * held total (a string of msat), how many entries paid in, and the last `last` payments, newest first, each with the round's
 * game when `gameOf(roundHex)` names one. Rows of another federation are not counted.
 */
export function reserveFigures(rows, { federationId, last = RESERVES_LAST, gameOf = () => null } = {}) {
  const mine = (rows || []).filter((r) => !federationId || r.federationId === federationId);
  const heldMsat = mine.reduce((t, r) => t + BigInt(r.amountMsat), 0n);
  const shown = last === Infinity ? mine : mine.slice(-last);
  // WHAT A SLASH PAID IN (§27A.9.2, kanban #976): its own row and its own line, spent as any reserve
  const slashMsat = mine.filter((r) => r.item === SLASH_ITEM).reduce((t, r) => t + BigInt(r.amountMsat), 0n);
  return { heldMsat: String(heldMsat), slashMsat: String(slashMsat), entries: mine.length,
    paidIn: shown.slice().reverse().map((r) => ({ outpoint: r.outpoint, roundId: r.roundId, entryId: r.entryId, amountMsat: String(r.amountMsat),
      at: new Date(r.verifiedMs).toISOString(), game: gameOf(r.roundId) || null, image: r.senderOnContract && r.playerKey ? r.playerKey : null,
      ...(r.item ? { item: r.item } : {}), ...(r.item === SLASH_ITEM ? { kind: 'slash' } : {}) })) };
}

/**
 * A round's game id by the round's id, read once (kanban #6654): `read(roundHex)` answers it, or null for a round not held - which is asked again.
 * The id strings are shared, one a game; past `most` rounds the one kept longest goes.
 */
export function keptGameIds(read, { most = 20000 } = {}) {
  const kept = new Map(), ids = new Map();
  return (roundHex) => {
    const had = kept.get(roundHex);
    if (had !== undefined) return had;
    const got = read(roundHex);
    if (got === null || got === undefined) return null;
    if (!ids.has(got)) ids.set(got, got);
    kept.set(roundHex, ids.get(got));
    if (kept.size > most) kept.delete(kept.keys().next().value);
    return ids.get(got);
  };
}

/**
 * THE ROWS A SLASH'S EVENT NAMES FOR ONE FEDERATION (arbitration-events.js slashEvent): each its reserve payout, as a row of GET /reserves. They go through
 * `verifyPeerReserveRow` like every other seat's: signed by the arbitration set or not, a row is kept only once this seat's own port holds that contract.
 */
export function slashReserveRows(events, federationId) {
  const out = [];
  for (const said of events || []) {
    const e = (said && said.event) || said;
    if (!e || e.kind !== 'slash' || !isHex(e.round, 32) || !isHex(e.entry, 32)) continue;
    for (const r of e.reserves || []) if (r.federation === federationId && Number.isInteger(r.outIdx)) out.push({ outpoint: `${r.txid}:${r.outIdx}`, roundId: e.round, entryId: e.entry, amountMsat: r.msat, image: null, item: SLASH_ITEM });
  }
  return out;
}

/**
 * A RESERVE ROW ANOTHER SEAT LISTED, CHECKED HERE: `row` as GET /reserves lists it, `port` this seat's port into the row's
 * federation, `reserveKey` that federation's 33-byte reserve key. Answers { ok, row } - in the shape putDonationOutputs
 * keeps - or { ok: false, why }. The contract may carry the entry's player key as its image (pages from 0.0.2751) or zeros.
 */
export async function verifyPeerReserveRow({ row, port, reserveKey, federationId }) {
  if (!row || typeof row.outpoint !== 'string') return { ok: false, why: 'a row names its outpoint' };
  const [txHex, idx] = row.outpoint.split(':');
  // kanban #4349 (audit #4138 n91-parsing-gossip-1): one spelling per outpoint - lower-case txid, index with no leading zero. '<txid>:00' missed this
  // seat's own row at '<txid>:0' (donationOutputAt), was confirmed as output 0 and replaced that row with the peer's round, entry and item
  if (!/^[0-9a-f]{64}$/.test(txHex || '') || !/^(0|[1-9]\d{0,9})$/.test(idx || '') || row.outpoint.split(':').length !== 2) return { ok: false, why: `${row.outpoint} is no outpoint` };
  if (!isHex(row.roundId, 32) || !isHex(row.entryId, 32)) return { ok: false, why: 'a row names its round and entry' };
  let amountMsat;
  try { amountMsat = BigInt(row.amountMsat); } catch { return { ok: false, why: 'a row names its amount in msat' }; }
  if (amountMsat < 1n) return { ok: false, why: 'a reserve payment is at least 1 msat' };
  if (row.image !== null && row.image !== undefined && !isHex(row.image, 32)) return { ok: false, why: 'an image is a 32-byte key' };
  if (!port) return { ok: false, why: 'this seat reaches no port into that federation' };
  if (!(reserveKey instanceof Uint8Array) || reserveKey.length !== 33) return { ok: false, why: 'no reserve key is known for that federation' };
  const outpoint = { txid: fromHex(txHex), outIdx: BigInt(idx) };
  const image = row.image ? fromHex(row.image) : null;
  const [st, zeroId, keyedId] = await Promise.all([port.status(outpoint), port.contractId(donationContractFields({ recipientPk: reserveKey, amountMsat })),
    image ? port.contractId(donationContractFields({ recipientPk: reserveKey, amountMsat, image })) : Promise.resolve(null)]);
  if (!st || !st.stored) return { ok: false, why: `the federation holds nothing at ${txHex.slice(0, 16)}…:${idx}` };
  const stored = String(st.stored.contractId);
  const senderOnContract = keyedId !== null && String(keyedId) === stored;
  if (!senderOnContract && String(zeroId) !== stored) return { ok: false, why: `the output at ${txHex.slice(0, 16)}…:${idx} is not ${amountMsat} msat to the reserve key` };
  // A PEER'S ROUND ID IS ITS WORD, NOT THIS SEAT'S (kanban #3844, audit #1489 r30-settle-1): the federation check binds key and amount, not the
  // round, so the row is kept with `peer: true` - reserveRowsOfNetwork never takes a peer's zero round id as this network's own payout change.
  return { ok: true, row: { outpoint, entryId: fromHex(row.entryId), roundId: fromHex(row.roundId), federationId, recipientPk: reserveKey,
    amountMsat, contractId: stored, senderOnContract, image: senderOnContract ? row.image : null, peer: true,
    ...(typeof row.item === 'string' && row.item.length <= 120 ? { item: row.item } : {}) } };
}
