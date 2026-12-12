// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE DUTY TO POST THE ROUNDS 24 H AHEAD (2026-10-13 ~18:35Z): "Wir müssen jeden Tag verlässlich follow up rounds
// für alle Spiele und Networks posten, jeden Tag für die nächsten 24h. Das macht immer eine bestimmte deterministische node die gerade
// Dienst hat ... diese node postet die Runden die in 24h starten. Wichtig ist dass keine gap entsteht. Wenn die Node ihren Slot verpasst,
// macht die nächste Node, verantwortlich für die nächste Runde das ... Bis es gepostet ist. Nur eine node postet die runde."
//
//   SLOT          one UTC hour. Slot i's duty is the rounds of hour i + 24: [(i + 24) h, (i + 25) h), for every plan item (a game in a
//                 network/federation) - one grid each.
//   WHO           the census at the slot's anchor - the first block whose median time past is beyond the slot's start less 3 h, fixed for
//                 everybody once it exists - ranked by H(duty tag || network_id || slot || node key) (BLWP/v1/DUTY, ARENA/v1/DUTY from the switch: tag-switch.js); the first is on duty.
//   POSTED        a slot of an item is posted when a transaction carries its marker, OP_RETURN "ARN" 'D' slot item (duty marker), in the
//                 chain or the mempool, beside the grid's series publications.
//   MISSED        the duty node of the CURRENT slot posts every slot of the last DUTY_LOOKBACK_SLOTS not posted yet, oldest first, before
//                 its own - so a missed slot falls to the next slot's node, and the next after that, until it is posted; at any moment
//                 only the current slot's node posts, and a missed slot keeps more than 4 h of lead.
import { Writer } from './encode.js';
import { taggedHash, bytesToBigInt, sha256, toHex } from './hash.js';
import { TAG, TWO_ZERO_VERSION } from './constants.js';
import { gameListing } from './game-listing.js';
import { OP_RETURN, parseTransaction, commitmentsOf } from './tx.js';
import { tagAt } from './tag-switch.js';

export const DUTY_SLOT_MS = 3600000;
export const DUTY_AHEAD_SLOTS = 24;
export const DUTY_LOOKBACK_SLOTS = 20;
export const DUTY_ANCHOR_BACK_MS = 3 * 3600000;
/** A grid's committee time is its first start less this: long enough for the publication to confirm and its beacon to be 6 deep. */
export const DUTY_COMMITTEE_LEAD_MS = 6 * 3600000;

export const slotOf = (ms) => Math.floor(Number(ms) / DUTY_SLOT_MS);
export const slotStartMs = (slot) => slot * DUTY_SLOT_MS;
/** The hour whose rounds slot `slot` posts: [start, end) ms. */
export const targetWindow = (slot) => ({ startMs: (slot + DUTY_AHEAD_SLOTS) * DUTY_SLOT_MS, endMs: (slot + DUTY_AHEAD_SLOTS + 1) * DUTY_SLOT_MS });

/**
 * THE SLOT'S ANCHOR HEIGHT: the first block whose median time past is beyond the slot's start less 3 h. `mtpAt(height)` the chain's
 * median time past (s) at a height; `tip`. Median time never falls, so the answer is the same for everybody once the block exists;
 * null while it does not.
 */
export async function anchorHeight(slot, { mtpAt, tip, low = 0, slotMs = DUTY_SLOT_MS, backMs = DUTY_ANCHOR_BACK_MS }) {
  const want = (slot * slotMs - backMs) / 1000;   // backMs: a regtest day round's shorter day, D/8 (kanban #3990)
  if ((await mtpAt(tip)) <= want) return null;
  let lo = low, hi = tip;                              // the first h with mtp > want, by bisection (mtp is non-decreasing)
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if ((await mtpAt(mid)) > want) hi = mid; else lo = mid + 1; }
  return lo;
}

// (dutyU32, not u32: this module joins the client bundle, where another u32 already lives)
const dutyU32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n >>> 0, false); return b; };

/**
 * A node's rank for a slot: H_duty(network_id || slot || node key) - the tag by the slot's hour (tag-switch.js, kanban #525). `sw`: the
 * tag switch to read it with - this process's network's unless given (a client names the contract's network's: dutyRoundStands below).
 */
export function dutyTicket(networkId, slot, nodeKey, sw = undefined) {
  const w = new Writer(); w.bytes32(networkId); w.u32(slot); w.bytes32(nodeKey);
  const tag = sw === undefined ? tagAt('duty', { ms: slot * 3_600_000 }) : tagAt('duty', { ms: slot * 3_600_000 }, sw);
  return bytesToBigInt(taggedHash(tag, w.finish()));
}

/** The slot's nodes in duty order (node keys, 32 bytes each; one per key): the first is on duty. */
export function dutyOrder({ networkId, slot, nodeKeys, sw = undefined }) {
  const keys = [...new Map((nodeKeys || []).map((k) => [toHex(k), k])).values()];
  return keys.map((k) => ({ k, t: dutyTicket(networkId, slot, k, sw) })).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)).map((x) => x.k);
}

/**
 * THE DUTY ORDER IS NOT GRINDABLE (RULED 2026-11-07, kanban #1291 / #1325; §5A.3, §5A.4): a node's place is drawn by its BOND, never its key -
 * ticket H_duty(network_id || d || bond outpoint), drawn bond-weighted as every committee is (sortition.js): all of a node key's bonds count as one,
 * their sats summed into its weight and its ticket drawn on its lowest outpoint; the score ticket / weight, compared cross-multiplied in integers,
 * lowest first. The weight is the bond in sats - linear, as the committees' (a day has no round contract, so no role floor to normalise by; a
 * floor only rounds). A key hash could be ground by minting keys; an outpoint costs a bond.
 */
export function dutyBondTicket(networkId, slot, entry, sw = undefined) {
  const w = new Writer(); w.bytes32(networkId); w.u32(slot); w.bytes32(entry.txid); w.u32(entry.vout);
  const tag = sw === undefined ? tagAt('duty', { ms: slot * 3_600_000 }) : tagAt('duty', { ms: slot * 3_600_000 }, sw);
  return bytesToBigInt(taggedHash(tag, w.finish()));
}
const dutyOutpointCmp = (a, b) => { for (let i = 0; i < 32; i++) if (a.txid[i] !== b.txid[i]) return a.txid[i] - b.txid[i]; return a.vout - b.vout; };
/** The day's node keys in duty order from census entries ({ pubkey, txid, vout, bondSats }): the first is on duty. */
export function dutyDrawOrder({ networkId, slot, entries, sw = undefined }) {
  const byKey = new Map();
  for (const e of entries || []) {
    if (!e || !(e.pubkey instanceof Uint8Array) || !(e.txid instanceof Uint8Array)) continue;
    const k = toHex(e.pubkey);
    const had = byKey.get(k);
    if (!had) { byKey.set(k, { entry: e, bondSats: BigInt(e.bondSats || 0) }); continue; }
    had.bondSats += BigInt(e.bondSats || 0);
    if (dutyOutpointCmp(e, had.entry) < 0) had.entry = e;
  }
  const scored = [...byKey.values()].filter((x) => x.bondSats > 0n)
    .map(({ entry, bondSats }) => ({ k: entry.pubkey, t: dutyBondTicket(networkId, slot, entry, sw), w: bondSats, entry }));
  scored.sort((a, b) => { const l = a.t * b.w, r = b.t * a.w; return l < r ? -1 : l > r ? 1 : dutyOutpointCmp(a.entry, b.entry); });
  return scored.map((x) => x.k);
}

/** A plan item's 4-byte tag: the first 4 bytes of sha256 of its name ("rps-fed-337ae01a", "updown-fed-...") - fixed by the name. */
export const itemTag = (name) => sha256(new TextEncoder().encode(String(name))).subarray(0, 4);

const MAGIC = [0x41, 0x52, 0x4e, 0x44];                   // "ARN" 'D'
/** The duty marker's payload: "ARN" 'D' || slot (u32) || item tag (4 bytes) - 12 bytes. */
export function dutyMarkerPayload(slot, itemName) {
  const p = new Uint8Array(12); p.set(MAGIC, 0); p.set(dutyU32(slot), 4); p.set(itemTag(itemName), 8); return p;
}
/** The output that carries it: zero value, OP_RETURN, one direct push. */
export function dutyMarkerOutput(slot, itemName) {
  const payload = dutyMarkerPayload(slot, itemName);
  const script = new Uint8Array(2 + payload.length); script[0] = OP_RETURN; script[1] = payload.length; script.set(payload, 2);
  return { value: 0n, script };
}
/** The duty markers a transaction carries: [{ slot, tag hex }]. */
export function dutyMarkersOf(raw) {
  let tx; try { tx = typeof raw === 'object' && raw.outputs ? raw : parseTransaction(raw); } catch { return []; }
  return commitmentsOf(tx).filter((p) => p.length === 12 && MAGIC.every((b, i) => p[i] === b))
    .map((p) => ({ slot: new DataView(p.buffer, p.byteOffset).getUint32(4, false), tag: toHex(p.subarray(8, 12)) }));
}

/**
 * THE SERIES A POSTING PUBLISHES: the ids of its "ARN" SERIES outputs (36 bytes, kind 'S'), hex - so who posted a day can be read from
 * the series' own signed lines, their creator key (kanban #702, 2026-10-26: "In health also say who posted that round")
 */
export function postedSeriesOf(raw) {
  let tx; try { tx = typeof raw === 'object' && raw.outputs ? raw : parseTransaction(raw); } catch { return []; }
  return commitmentsOf(tx).filter((p) => p.length === 36 && p[0] === 0x41 && p[1] === 0x52 && p[2] === 0x4e && p[3] === 0x53).map((p) => toHex(p.subarray(4, 36)));
}

/** A slot before the current one counts as missed only this long into the current slot: a last-minute post has time to be seen. */
export const DUTY_MISS_GRACE_MS = 5 * 60000;

/**
 * WHAT THE CURRENT SLOT'S DUTY NODE POSTS NOW for one item: its own slot, and - from DUTY_MISS_GRACE_MS into its slot - every earlier
 * slot of the last DUTY_LOOKBACK_SLOTS whose marker is not seen (`posted` a Set of slots), oldest first. [] for a node not on duty.
 */
export function slotsToPost({ nowMs, onDuty, posted, lookback = DUTY_LOOKBACK_SLOTS }) {
  if (!onDuty) return [];
  const nowSlot = slotOf(nowMs);
  const out = [];
  const missedToo = Number(nowMs) - slotStartMs(nowSlot) >= DUTY_MISS_GRACE_MS;
  if (missedToo) for (let i = nowSlot - lookback; i < nowSlot; i++) if (!posted.has(i)) out.push(i);
  if (!posted.has(nowSlot)) out.push(nowSlot);
  return out;
}

// ONE POSTING PER GAME PER DAY (2026-10-14 ~11:22Z: "Each game may only have one round posting per day and the fees must be as low
// as possible"). The slot is a UTC day: day d's duty is the rounds of day d + 1 - one transaction per game carrying every federation's
// series of it, at the lowest fee the network relays. Who posts: the census at the day's anchor in duty order, as above; the first is due
// from the day's start, and each next one an hour after the one before it while the day's marker is not seen - so a missed post falls
// to the next node within the same day, long before the grid's committee time (the next day's start less DUTY_COMMITTEE_LEAD_MS).
export const DUTY_DAY_MS = 86400000;
export const DUTY_FALLBACK_MS = 3600000;
export const daySlotOf = (ms) => Math.floor(Number(ms) / DUTY_DAY_MS);
export const dayStartMs = (slot) => slot * DUTY_DAY_MS;
/** NO REGULAR POSTING AFTER 12:00 UTC OF THE POSTING DAY (kanban #742, 2026-10-29 ~23:20Z: "neue Runden wirklich um 12 gepostet werden,
 *  nicht später außer emergency"): a day's primary and backup are posted between 00:00 and 12:00 UTC of the day before it, never after - a
 *  rank-11 node that did not see the day's posting re-posted the 10-30 primaries at 20:51Z; after 12:00 only an emergency grid is posted. */
export const DUTY_POST_BY_MS = 12 * 3600000;
/** The day whose rounds day `slot` posts: [start, end) ms - the next day. */
export const targetDay = (slot) => ({ startMs: (slot + 1) * DUTY_DAY_MS, endMs: (slot + 2) * DUTY_DAY_MS });
/** Is the day's post due from the node at `rank` (0 = first in duty order) now? Not once the day's marker is seen (`posted`). */
export function dayPostDue({ nowMs, slot, rank, posted }) {
  if (posted || !Number.isInteger(rank) || rank < 0) return false;
  return Number(nowMs) >= dayStartMs(slot) + rank * DUTY_FALLBACK_MS && Number(nowMs) < dayStartMs(slot) + DUTY_POST_BY_MS;   // not after 12:00Z (#742)
}

// THE BACKUP GRID (2026-10-26, the owner: "Yes make it part of the design, in the spec" - a second grid for every day from another node, so
// a day is never without a round; kanban #702). Every day gets a PRIMARY grid from the day's duty node (rank 1, above) and a BACKUP grid from
// the next node in the same order (rank 2; rank 3 an hour later if rank 2 has not posted it, up to DUTY_BACKUP_RANK_CAP), posted on its
// own: its own coins and publication, a census DUTY_BACKUP_CENSUS_DEPTH below the tip (the primary's is 6) taken from DUTY_BACKUP_AFTER_MS
// into the day, so at a later block, and a committee time DUTY_BACKUP_COMMITTEE_LEAD_MS before the day (the primary's 12 h) - one fork,
// reorg or conflicted coin does not take both. It carries the backup marker OP_RETURN "ARN" 'B' day item_tag (12 bytes) in place of the
// duty marker. The node that posted the primary never posts the backup.
//   PLAYED     one grid per window: a round of a backup series is offered, and takes entries, only while no round of the same game,
//              federation and start from a series that is not a backup is drawn on that seat - the primary is played while its committee
//              is drawable, otherwise the backup. A seat that holds an entry in a window's backup round takes none in its other rounds.
//   MISSED     a backup nobody posted leaves the day to its primary (and to the emergency grid when that dies) - nothing more.
export const DUTY_BACKUP_AFTER_MS = 2 * 3600000;
export const DUTY_BACKUP_COMMITTEE_LEAD_MS = 9 * 3600000;
export const DUTY_BACKUP_CENSUS_DEPTH = 12;
export const DUTY_BACKUP_RANK_CAP = 3;
const BACKUP_MAGIC = [0x41, 0x52, 0x4e, 0x42];            // "ARN" 'B'
/** The backup marker's output: "ARN" 'B' || day (u32) || item tag - zero value, OP_RETURN, one direct push. */
export function backupMarkerOutput(slot, itemName) {
  const payload = new Uint8Array(12); payload.set(BACKUP_MAGIC, 0); payload.set(dutyU32(slot), 4); payload.set(itemTag(itemName), 8);
  const script = new Uint8Array(14); script[0] = OP_RETURN; script[1] = 12; script.set(payload, 2);
  return { value: 0n, script };
}
/** Every duty and backup marker a transaction carries: [{ slot, tag hex, kind: 'D' | 'B' }]. */
export function dayMarkersOf(raw) {
  let tx; try { tx = typeof raw === 'object' && raw.outputs ? raw : parseTransaction(raw); } catch { return []; }
  return commitmentsOf(tx).filter((p) => p.length === 12 && p[0] === 0x41 && p[1] === 0x52 && p[2] === 0x4e && (p[3] === 0x44 || p[3] === 0x42))
    .map((p) => ({ slot: new DataView(p.buffer, p.byteOffset).getUint32(4, false), tag: toHex(p.subarray(8, 12)), kind: p[3] === 0x42 ? 'B' : 'D' }));
}
/** Is a series publication a backup grid's: its transaction carries a backup marker. */
export const isBackupPublication = (raw) => dayMarkersOf(raw).some((m) => m.kind === 'B');
/**
 * Is the day's backup due from the node at `rank` (0 = the day's duty node, which never posts it) now: rank 1 from DUTY_BACKUP_AFTER_MS into
 * the day, each next rank an hour later, up to `cap` - not once the day's backup marker is seen, never from the node that posted the primary.
 */
export function backupPostDue({ nowMs, slot, rank, posted, postedPrimary = false, cap = DUTY_BACKUP_RANK_CAP }) {
  if (posted || postedPrimary || !Number.isInteger(rank) || rank < 1) return false;
  return Number(nowMs) >= dayStartMs(slot) + DUTY_BACKUP_AFTER_MS + (Math.min(rank, cap) - 1) * DUTY_FALLBACK_MS && Number(nowMs) < dayStartMs(slot) + DUTY_POST_BY_MS;
}
/**
 * WHICH ROUNDS OF ONE WINDOW ARE PLAYED (the rule above), from what a seat sees of the rounds of one game, federation and start: `rows`
 * [{ id, backup: bool|null, drawn: bool, entries: n, unseated?: bool }] -> the Set of ids offered. A row whose role is not known yet (its
 * publication not read) counts as not a backup.
 *
 * A PRIMARY WHOSE ENTRY OPENED WITHOUT ITS SEATING CERTIFICATE IS NOT DRAWN FOR THIS RULE (kanban #1119, measured 2026-11-04 10:43Z: primary b3f22953
 * stood uncertified all window, backup 7ac5dbc0 was seated, and every seat answered the backup played: false). `unseated`: the round's entry has
 * opened on this seat's clock and this seat holds no certificate of both its roles - then the backup is played, unless the primary is certified after
 * all before the backup takes an entry.
 */
export function playedOfWindow(rows) {
  const primaryDrawn = rows.some((r) => !r.backup && r.drawn && !r.unseated);
  const backupTaken = rows.some((r) => r.backup && r.entries > 0);
  const out = new Set();
  for (const r of rows) if (r.backup ? !primaryDrawn || r.entries > 0 : !backupTaken || r.entries > 0) out.add(r.id);
  return out;
}

// ONLY THE DUTY GRIDS' ROUNDS ARE ABSENCE PROOFS (multiplayer_p2p.md §5A.3 "Only the duty postings' rounds prove an absence", protocol
// 22, kanban #727). A seating or heartbeat certificate proves a node absent only for a round of a DUTY posting of its day: the day's
// primary grid, its backup grid or an emergency grid - a publication carrying the day marker ("ARN" 'D' or 'B', day, item tag) of one of
// the protocol's duty items, posted by a node within the first DUTY_PROOF_RANKS of that day's duty order. Anyone can post a series, and
// anyone can write a marker into an OP_RETURN; what nobody can do on demand is stand in the day's duty order - that is the chain
// census's rank. A round of any other series (a table someone posted themselves, a test grid) proves nothing. The checker reads the
// rank over the round's own census as its root commits it: every seat checks that root against its chain, the client against the root,
// so every checker reads one list. (The duty node reads its own rank over the census at the day's anchor, duty-day.js orderOf; the two
// differ by at most the bonds confirmed between the anchor and the series' census block. A posting at a rank the proof rule does not
// take is played as before; its rounds prove nothing, which is all.)
/** A proof round's creator is within the first 3 of its day's duty order: ranks 1-3 post the primary, 2-3 the backup, 1.. the emergency. */
export const DUTY_PROOF_RANKS = 3;
/** The apps a day duty posts (duty-day.js DUTY_APPS): their items are `<app>-day`, their emergency grids' `<app>-day-emergency`. */
export const DUTY_PROOF_APPS = Object.freeze(['updown', 'rps', 'nextblock']);
/** At most this many emergency grids of one day and app count (duty-guard.js DUTY_EMERGENCY_MAX posts at most 3). */
export const DUTY_EMERGENCY_CAP = 3;
/** The duty items by their marker tag (hex): { app, item, emergency }. */
export const DUTY_PROOF_ITEMS = Object.freeze(Object.fromEntries(DUTY_PROOF_APPS.flatMap((app) => [
  [toHex(itemTag(`${app}-day`)), Object.freeze({ app, item: `${app}-day`, emergency: false })],
  [toHex(itemTag(`${app}-day-emergency`)), Object.freeze({ app, item: `${app}-day-emergency`, emergency: true })]])));
/** The game names of the three apps' families (duty-guard.js DUTY_APP_NAMES): their further template shapes are `<app>-day-s<i>`. */
export const DUTY_PROOF_APP_NAMES = Object.freeze({ updown: 'btc-updown-15m', rps: 'rock-paper-scissors', nextblock: 'nextblock' });
/**
 * AND THEIR DEVELOPER KEYS (kanban #4582): a family is a game name under one developer key, so the legacy `<app>-day-s<i>` names belong to the
 * app's own key only - Next Block's and Rock Paper Scissors' signed manifests (nextblock-manifest.js, rps-manifest.js) and BTC Up or Down's
 * (known-games.js attested.devKey). A same-name game under any other key is a family like any other (`t-<name>-<dev 16 hex>`): matched by name
 * alone, a clone took the genuine family's shape-1 tags, its first-confirmed posting made the real day's rounds prove nothing and answered the
 * real emergency grid's isPrimaryOf.
 */
export const DUTY_PROOF_APP_DEVS = Object.freeze({
  updown: Object.freeze(['65bcaf4120e334b6c17f276376d0b7129866317ab2a9b178ae0188e9c358a11a']),
  rps: Object.freeze(['db57bd7ad41ef92d72fb53a6d4bf5f4b614150fadeedf5430be1af7814091dab']),
  nextblock: Object.freeze(['5b8dee95235997d24c9a6e1d9c2c8cdb7e8fecaa79d3a19186df4375e50020e4']) });
/** The legacy app (`updown` | `rps` | `nextblock`) whose family is `name` under developer key `devHex`, or undefined (kanban #4582). */
export const legacyAppOf = (name, devHex) => Object.keys(DUTY_PROOF_APP_NAMES)
  .find((a) => DUTY_PROOF_APP_NAMES[a] === name && DUTY_PROOF_APP_DEVS[a].includes(String(devHex).toLowerCase()));
// EVERY LISTED FAMILY'S DAY ITEMS PROVE FROM PROTOCOL 40 (§25A.4, RULED 2026-11-29 on kanban #3970, comment 12041): "every day item that duty
// posts for a LISTED family at the day's census ... is a duty-proof item, and its seatings and slots count for presence and for an absence claim
// exactly as updown-day, rps-day and nextblock-day do today." The item names are the poster's (duty-poster.js templateFamilies): a family - a
// game name under one developer key - posts `t-<name>-<dev 16 hex>-day` for its shape 0 and `...-day-s<i>` for its further shapes; a legacy
// app's family keeps `<app>-day` (DUTY_PROOF_ITEMS) and posts `<app>-day-s<i>`; each with its `-emergency` item. A round's item is read against
// ITS OWN game's family only (its manifest, gameIdOf = the contract's game id), so no family can mark another's rounds. Three bounds
// (dutyRoundStands, presence.js): (a) the round's game is listed at the round's census (7 nodes, 34 %); (b) it counts only against a node that
// census names as hosting the game; (c) the existing limits are counted over all items together. Below 40 nothing changes.
/** A family's item base: `t-<name, lowercased, a-z0-9- only, 40 at most>-<the developer key's first 16 hex>`. */
export const familyItemBase = (name, devHex) => `t-${String(name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)}-${String(devHex).toLowerCase().slice(0, 16)}`;
/** Each plain day item of a family with `shapes` duty shapes (the poster's names; a legacy app's shape 0 is DUTY_PROOF_ITEMS'). */
export function familyDayItems({ name, devHex, shapes }) {
  const app = legacyAppOf(name, devHex);   // the name under the app's own developer key, never the name alone (kanban #4582)
  const base = familyItemBase(name, devHex), out = [];
  for (let i = 0; i < Math.min(Number(shapes) || 0, 64); i++) {
    if (app) { if (i) out.push(`${app}-day-s${i}`, `${base}-day-s${i}`); continue; }
    out.push(i ? `${base}-day-s${i}` : `${base}-day`);
  }
  return out;
}
/**
 * A ROUND'S OWN FAMILY'S DUTY ITEMS by marker tag (hex) -> { app, item, emergency, family: true, primaryTag }, from its game's manifest `m`
 * (decoded: gameName, gameDevPubkey, duty). `app` is the plain item - one item's emergency grids answer to that item's primary alone. Empty
 * for a manifest with no duty template.
 */
export function familyDutyItemsOf(m) {
  const out = new Map();
  if (!m || typeof m.gameName !== 'string' || !(m.gameDevPubkey instanceof Uint8Array) || !Array.isArray(m.duty) || !m.duty.length) return out;
  for (const item of familyDayItems({ name: m.gameName, devHex: toHex(m.gameDevPubkey), shapes: m.duty.length })) {
    const primaryTag = toHex(itemTag(item));
    if (DUTY_PROOF_ITEMS[primaryTag]) continue;
    out.set(primaryTag, Object.freeze({ app: item, item, emergency: false, family: true, primaryTag }));
    const e = `${item}-emergency`;
    out.set(toHex(itemTag(e)), Object.freeze({ app: item, item: e, emergency: true, family: true, primaryTag }));
  }
  return out;
}
/**
 * THE DUTY MARKER A PUBLICATION CARRIES: the first "ARN" 'D' / 'B' marker of a duty item - { slot, tag, kind, app, item, emergency,
 * primaryTag, family? } - or null (no marker, or none of a duty item; a 'B' marker on an emergency item is none: a backup posts no emergency
 * grid). `family` (familyDutyItemsOf of the round's own game, protocol 40) adds that family's items to the three apps'.
 */
export const dutyMarkerOf = (raw, family = null) => dutyMarkerAmong(dayMarkersOf(raw), family);
/** The same, over day markers already read (dayMarkersOf's). */
export function dutyMarkerAmong(marks, family = null) {
  for (const m of marks || []) {
    const it = DUTY_PROOF_ITEMS[m.tag] || (family instanceof Map ? family.get(m.tag) : null);
    if (!it || (m.kind === 'B' && it.emergency)) continue;
    return { ...m, app: it.app, item: it.item, emergency: it.emergency, primaryTag: it.primaryTag || toHex(itemTag(`${it.app}-day`)), ...(it.family ? { family: true } : {}) };
  }
  return null;
}
/** One day's postings are keyed by day, item and kind: one primary, one backup, DUTY_EMERGENCY_CAP emergency grids. */
export const dutyPostingKey = (m) => `${m.slot}:${m.tag}:${m.kind}`;
/**
 * THE DAY'S POSTINGS AMONG MARKED TRANSACTIONS IN CHAIN ORDER (`marked`: [{ txid, marker }] by height, then by position in the block -
 * confirmed only): per day, item and kind the first confirmed transaction, and for an emergency item the first DUTY_EMERGENCY_CAP. The
 * duty rule reads "posted" the same way (the first confirmed publication is the one reimbursed; a duplicate is the duplicating node's
 * loss), so a node that posts a second primary of a day adds no proof round. Answers the Set of txids (hex) that count.
 */
export function dutyPostingsOf(marked) {
  const taken = new Map();
  const out = new Set();
  for (const { txid, marker } of marked || []) {
    if (!marker) continue;
    const k = dutyPostingKey(marker), n = taken.get(k) || 0;
    if (n >= (marker.emergency ? DUTY_EMERGENCY_CAP : 1)) continue;
    taken.set(k, n + 1);
    out.add(String(txid).toLowerCase());
  }
  return out;
}
/**
 * DOES THIS ROUND STAND AS A DUTY ROUND: `contract` names its creator and starts in the day the marker's slot posts (targetDay), and
 * the creator is within the first DUTY_PROOF_RANKS of the day's duty order over `orderEntries` (the entries of the round's census as its
 * root commits it: the order is drawn by bond, kanban #1325), `sw` the network's tag switch, `primaryConfirmed` whether the day's primary of the
 * marker's app is confirmed (read for an emergency marker; kanban #1348). { ok, rank, marker } or { ok: false, why }.
 */
/** IS `m` THE DAY'S PRIMARY OF THE SAME APP AS THE EMERGENCY MARKER `of`: the same day (slot), the app's plain day item, kind 'D' (kanban #1348). */
/** `m` may be a raw day marker (dayMarkersOf): it is the primary when it carries the plain item's tag (`of.primaryTag`) - kanban #3970. */
export const isPrimaryOf = (m, of) => !!m && !!of && m.kind === 'D' && !m.emergency && m.slot === of.slot
  && (of.primaryTag ? m.tag === of.primaryTag : m.app === of.app);
export function dutyRoundStands({ contract, marker, orderEntries, sw = undefined, primaryConfirmed = null }) {
  if (!marker) return { ok: false, why: 'its publication carries no duty marker: not a duty posting, so no proof' };
  if (!contract || !(contract.creatorPubkey instanceof Uint8Array)) return { ok: false, why: 'it names no creator, so it is nobody\'s duty posting' };
  if (!(contract.networkId instanceof Uint8Array) || typeof contract.startTimeMs !== 'bigint') return { ok: false, why: 'it names no network or no start' };
  const day = targetDay(marker.slot);
  const start = Number(contract.startTimeMs);
  if (!(start >= day.startMs && start < day.endMs))
    return { ok: false, why: `its publication is marked as day ${new Date(day.startMs).toISOString().slice(0, 10)}'s ${marker.item}, and the round starts on ${new Date(start).toISOString().slice(0, 10)}` };
  const order = dutyDrawOrder({ networkId: contract.networkId, slot: marker.slot, entries: orderEntries, sw });
  const creator = toHex(contract.creatorPubkey);
  const rank = order.findIndex((k) => toHex(k) === creator);
  if (rank < 0) return { ok: false, why: `its creator ${creator.slice(0, 16)} is not in the round's census, so not in its day's duty order` };
  if (rank >= DUTY_PROOF_RANKS) return { ok: false, why: `its creator ${creator.slice(0, 16)} is rank ${rank + 1} of its day's duty order; a duty posting is by one of the first ${DUTY_PROOF_RANKS}` };
  // A CONFLICTED PRIMARY'S CREATOR PROVES NOTHING BY ITS EMERGENCY GRIDS (§5A.3, RULED 2026-11-08 kanban #1348, chain-only): on a day with no confirmed
  // primary of the item, the emergency grids of the day's rank-1 node count for no proofs - it could have killed its own primary with its own coins
  // to run the day's proof rounds alone. Its rounds are still played; ranks 2 and 3's grids still count. `primaryConfirmed`: the checker's read of
  // its chain (a seat) or of the primary's publication proven into its headers (the client); not known counts as none.
  if (marker.emergency && rank === 0 && primaryConfirmed !== true)
    return { ok: false, why: `its creator is rank 1 of its day's duty order and posted an emergency grid on a day with no confirmed ${marker.family ? marker.app : `${marker.app}-day`} primary: that grid proves nothing (§5A.3)` };
  // FROM 40, ONLY A LISTED FAMILY'S ROUND, AND ONLY AGAINST ITS HOSTS (ruling 12041 on kanban #3970, bounds (a) and (b)): the round's game listed at
  // the round's census (game-listing.js: 7 nodes, 34 %) - a game somebody hosts alone proves nothing - and `named` the census nodes hosting it
  // (census.js eligibleFor's pool: a market every bonded node hosts names all): a node that does not host the game is never absent there.
  // A family item below 40 is no duty item. The three apps' rounds below 40 stand exactly as before.
  const v = Number(contract.protocolVersion);
  if (marker.family && !(v >= TWO_ZERO_VERSION))
    return { ok: false, why: `its publication is marked as ${marker.item}, a family's day item, and the round is protocol ${contract.protocolVersion}: below ${TWO_ZERO_VERSION} only the three apps' items prove` };
  if (v >= TWO_ZERO_VERSION) {
    const gameId = contract.gameId instanceof Uint8Array ? contract.gameId : null;
    const l = gameId ? gameListing(orderEntries || [], gameId) : { listed: false, why: 'it names no game' };
    if (l.listed !== true) return { ok: false, why: `its game is not listed at the round's census (${l.why}): a game not listed proves nothing` };
    const all = !!(contract.event && contract.event.allBonded === true), gid = toHex(gameId);
    const named = new Set((orderEntries || []).filter((e) => all || (Array.isArray(e.hostedGames) && e.hostedGames.some((g) => (g instanceof Uint8Array ? toHex(g) : String(g).toLowerCase()) === gid)))
      .map((e) => (e.pubkey instanceof Uint8Array ? toHex(e.pubkey) : String(e.pubkey).toLowerCase())));
    return { ok: true, rank: rank + 1, marker, named };
  }
  return { ok: true, rank: rank + 1, marker };
}
