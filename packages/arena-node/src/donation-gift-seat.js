// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A DONATION TO THE DEVELOPERS, AS A SEAT KEEPS IT (protocol donation-gift.js): the donor's signed record checked twice -
// by its own terms against the set this seat holds for its target (giftStands: the split of its total over those keys), and against
// the federation, output by output, as an item purchase's are (item-purchase-seat.js): at each outpoint the federation holds the
// pre-expired payout contract to that key for exactly that msat with the donor's key as its image. One transaction is one gift.
// Kept, each output is indexed under its recipient key (donation_outputs), where GET /donations?key= serves a round's donations, so
// the developer's own client redeems it as it redeems those.
import { giftStands, encodeDonationGift, decodeDonationGift, GIFT_TO_BOTH } from '../../arena-protocol/src/donation-gift.js';
import { donationContractFields } from './stake-lock-signer-node.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { vestedShares, vestedSetsNear, VESTING_DAY_BLOCKS, VESTING_STEPS_BACK } from '../../arena-protocol/src/donation.js';

/**
 * THE NETWORK SPLITS A PAGE MAY HAVE PAID (kanban #4600): the page splits a gift or a purchase over the set IN FORCE at its lobby round's
 * census height (donation-pay.js), a seat checks at its own tip - when an approved set change lies between the two, the tip's set and
 * its vesting steps (vestedSetsNear, #3293) are not the one paid, and every seat refused a paid record. `setAt(h)` answers the network
 * set's recipients in force at height h (the seat's own verified donationSetInForce) or null; `censusHeights` the census heights of
 * this seat's recent rounds. Answered: the tip's vested sets first, then the set in force and vested at each of those census heights
 * and at each vesting step below the tip - only heights at most the tip and at most VESTING_STEPS_BACK days below it, at most 8
 * census heights, distinct splits once.
 */
// A PAID RECORD HANDED AGAIN DAYS LATER (kanban #4659, audit wf20 d0-longrun-donate-2): the page keeps a paid record and hands it again after
// a closed tab, a sleeping laptop or an outage ("handed again, never paid again") - its split was made days below the tip, past
// VESTING_STEPS_BACK, and every seat refused it for good while the federation held the outputs. `atMs` (the record's own signed date) and
// `nowMs`: one more vesting day is read below the tip per day the record is old, at most RESUMED_RECORD_DAYS_MAX more. A donor who
// backdates his record only picks an earlier split of the same developers' set (each one a split the protocol paid at its height),
// never a set from above the tip, and never less in total.
export const RESUMED_RECORD_DAYS_MAX = 30;
export function resumedDaysOf(atMs, nowMs) {
  const at = Number(atMs), now = Number(nowMs);
  if (!Number.isFinite(at) || !Number.isFinite(now) || at >= now) return 0;
  return Math.min(RESUMED_RECORD_DAYS_MAX, Math.ceil((now - at) / 86400000));
}
export function networkSetsNear({ setAt, height, censusHeights = [], atMs = null, nowMs = Date.now() }) {
  const back = VESTING_STEPS_BACK + (atMs === null || atMs === undefined ? 0 : resumedDaysOf(atMs, nowMs));   // kanban #4659
  const tip = Number(height) || 0, floor = tip - back * VESTING_DAY_BLOCKS;
  const tipSet = setAt(tip);
  const out = tipSet ? [...vestedSetsNear(tipSet, tip)] : [];
  const keyOf = (set) => (Array.isArray(set) ? set.map((r) => `${r && r.recipientPk ? toHex(r.recipientPk) : ''}:${r && r.shareBps}`).join(',') : '');
  const seen = new Set(out.map(keyOf));
  const heights = [];
  for (const h of (Array.isArray(censusHeights) ? censusHeights : []).slice(0, 8)) if (Number.isSafeInteger(Number(h))) heights.push(Number(h));
  for (let k = 1; k <= back; k++) heights.push(tip - k * VESTING_DAY_BLOCKS);
  for (const h of heights) {
    if (h > tip || h < floor || h < 0) continue;
    let r = null; try { r = setAt(h); } catch { r = null; }
    if (!Array.isArray(r)) continue;
    const set = vestedShares(r, h), key = keyOf(set);
    if (!seen.has(key)) { seen.add(key); out.push(set); }
  }
  return out;
}

export const DONATION_GIFTS_SQL = `CREATE TABLE IF NOT EXISTS donation_gifts (
  id TEXT PRIMARY KEY, donor TEXT NOT NULL, target INTEGER NOT NULL, game_dev TEXT NOT NULL, game_name TEXT NOT NULL,
  txid TEXT NOT NULL UNIQUE, total_msat TEXT NOT NULL, bytes BLOB NOT NULL, signature BLOB NOT NULL, kept_ms INTEGER NOT NULL)`;

/**
 * CHECK AND KEEP ONE GIFT. `g` the decoded record with its `signature`; `recipients` the set this seat holds for its target; `port`
 * the federation's lock port (status, contractId); `db` the seat's store; `verify` BIP340; `keepRows(rows)` the store's
 * putDonationOutputs. Answers { ok, id, kept: 'new' | 'held' } or { ok: false, status, why }.
 */
// A SEAT-WIDE BUDGET OF FEDERATION ASKS (kanban #4667, audit wf20-d1-outsider-donate-1, #2752/#4298 again): POST /donation-gift is open to
// anyone, and a stranger's self-signed junk zap (fresh key, made-up txid, the exact split) passes every local check - each cost a status read
// on the stake-lock read path every honest stake and fee check waits in, and a contract-id run, without limit. At most
// FEDERATION_GIFT_ASKS_PER_SEC gifts a second per seat are now checked against the federation (above it 503, ask again), and the contract id
// is run only for an output the federation holds something at.
export const FEDERATION_GIFT_ASKS_PER_SEC = 16;
const sharedGiftBudget = { second: -1, n: 0 };
// `networkSets` (kanban #3293): the network sets vested a few days back (vestedSetsNear), the tip's first - a split at any of them stands
export async function keepDonationGift({ g, recipients, networkSet = null, gameSet = null, networkSets = null, port, db, verify, keepRows, nowMs = Date.now(), budget = sharedGiftBudget }) {
  const no = (status, why) => ({ ok: false, status, why });
  let st = giftStands(g, { recipients, networkSet, gameSet, verify, nowMs });
  const both = g.target === GIFT_TO_BOTH;
  if (!st.ok && Array.isArray(networkSets) && (both ? networkSet : recipients)) for (const alt of networkSets.slice(1)) {
    const t = giftStands(g, both ? { recipients, networkSet: alt, gameSet, verify, nowMs } : { recipients: alt, networkSet, gameSet, verify, nowMs });
    if (t.ok) { st = t; break; }
  }
  if (!st.ok) return no(422, st.why);
  const id = toHex(st.id);
  db.exec(DONATION_GIFTS_SQL);
  const had = db.prepare('SELECT id FROM donation_gifts WHERE txid = ?').get(toHex(g.txid));
  if (had && had.id === id) return { ok: true, id, kept: 'held' };
  if (had) return no(409, `transaction ${toHex(g.txid).slice(0, 16)} already paid gift ${had.id.slice(0, 16)}: one payment is one gift`);
  if (!port) return no(503, 'this seat reaches no federation of that gift, so it cannot check its outputs');
  const second = Math.floor(Number(nowMs) / 1000);   // kanban #4667: the seat-wide budget, spent once per gift asked about
  if (budget.second !== second) { budget.second = second; budget.n = 0; }
  if (budget.n >= FEDERATION_GIFT_ASKS_PER_SEC) return no(503, 'this seat checks no more gifts against the federation this second: ask again shortly');
  budget.n++;
  const rows = [];
  for (const o of g.outputs) {
    const outpoint = { txid: g.txid, outIdx: BigInt(o.outIdx) };
    const at = `${toHex(g.txid).slice(0, 16)}…:${o.outIdx}`;
    const stored = await port.status(outpoint);
    if (!stored || !stored.stored) return no(409, `the federation holds nothing at ${at} (not accepted yet, or never)`);
    const want = await port.contractId(donationContractFields({ recipientPk: o.pk, amountMsat: o.msat, image: g.donor }));   // kanban #4667: only when held
    if (String(stored.stored.contractId) !== String(want)) return no(422, `the output at ${at} is not ${o.msat} msat to key ${toHex(o.pk).slice(0, 16)}… from the donor`);
    rows.push({ outpoint, entryId: st.id, roundId: new Uint8Array(32), federationId: g.federationId, recipientPk: o.pk, amountMsat: o.msat,
      contractId: String(stored.stored.contractId), senderOnContract: true, image: toHex(g.donor), item: giftItem(g) });
  }
  // AN OUTPUT ALREADY KEPT FOR AN ENTRY IS NOT A GIFT'S (kanban #2809, #1489 r22-settle-2): an entry's donation contract carries the player's key as
  // its image, so the player signed a gift over the same outputs and the rows were rewritten under the gift (INSERT OR REPLACE): the entry lost its
  // donation on every seat and the outputs were free for a second entry. A gift whose output this seat keeps for anything else is refused.
  let kept = null;
  try { kept = db.prepare('SELECT entry_id FROM donation_outputs WHERE outpoint = ?'); } catch { kept = null; }   // no table yet: nothing kept
  if (kept) for (const r of rows) {
    const h = kept.get(`${toHex(r.outpoint.txid)}:${r.outpoint.outIdx}`);
    if (h && toHex(new Uint8Array(h.entry_id)) !== id) return no(409, `the output at ${toHex(r.outpoint.txid).slice(0, 16)}…:${r.outpoint.outIdx} is kept here for entry ${toHex(new Uint8Array(h.entry_id)).slice(0, 16)}: one payment is one donation`);
  }
  db.prepare('INSERT OR IGNORE INTO donation_gifts (id, donor, target, game_dev, game_name, txid, total_msat, bytes, signature, kept_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, toHex(g.donor), g.target, toHex(g.gameDevPubkey), g.gameName || '', toHex(g.txid), String(g.totalMsat), Buffer.from(encodeDonationGift(g)), Buffer.from(g.signature), nowMs);
  if (keepRows) keepRows(rows);
  return { ok: true, id, kept: 'new', outputs: rows.length };
}

/**
 * WHAT A GIFT'S OUTPUTS ARE LISTED AS (GET /donations `item`): a zap, or the set and - from version 2 (kanban #672) - where it was given:
 * "donation · protocol · from site", "donation · protocol + rock-paper-scissors · from app:rock-paper-scissors".
 */
export function giftItem(g) {
  if (g.target === 2) return 'zap';
  const set = g.target === GIFT_TO_BOTH ? `protocol + ${g.gameName}` : g.gameName ? g.gameName : 'protocol';
  return `donation · ${set}${g.origin ? ` · from ${g.origin}` : ''}`;
}

/** The gifts a donor made, as this seat kept them, newest first: [{ id, target, gameName, txid, totalMsat, keptMs }]. */
export function giftsOf(db, donorHex) {
  db.exec(DONATION_GIFTS_SQL);
  return db.prepare('SELECT id, target, game_name, txid, total_msat, kept_ms FROM donation_gifts WHERE donor = ? ORDER BY kept_ms DESC LIMIT 200').all(String(donorHex).toLowerCase())
    .map((r) => ({ id: r.id, target: r.target, gameName: r.game_name, txid: r.txid, totalMsat: r.total_msat, keptMs: r.kept_ms }));
}

// EVERY GIFT AND ZAP FOR THE EXPLORER (kanban #683, 2026-10-26: "I don't see item purchases in the explorer"; #682: a gift "doesn't show in
// the explorer"): the gifts this seat kept after `since` (ms), oldest first, at most `limit` - a seat keeps every gift of its network (each
// is handed on to all), so one seat's list is the network's. By kept_ms, indexed: the explorer asks every minute.
export const DONATION_GIFTS_KEPT_SQL = 'CREATE INDEX IF NOT EXISTS donation_gifts_kept ON donation_gifts (kept_ms)';
export function giftsSince(db, { since = 0, limit = 200 } = {}) {
  db.exec(DONATION_GIFTS_SQL); db.exec(DONATION_GIFTS_KEPT_SQL);
  return db.prepare('SELECT id, bytes, kept_ms FROM donation_gifts WHERE kept_ms > ? ORDER BY kept_ms, id LIMIT ?').all(Number(since), Number(limit)).map((r) => {
    let g; try { g = decodeDonationGift(new Uint8Array(r.bytes)); } catch { return null; }
    return { id: r.id, kind: g.target === 2 ? 'zap' : 'donation', item: giftItem(g), target: g.target, donor: toHex(g.donor),
      gameDev: g.target === 0 ? null : toHex(g.gameDevPubkey), gameName: g.gameName || null, origin: g.origin || null, federation: toHex(g.federationId),
      txid: toHex(g.txid), totalMsat: String(g.totalMsat), outputs: g.outputs.map((o) => ({ outIdx: o.outIdx, pk: toHex(o.pk), msat: String(o.msat) })),
      atMs: Number(g.atMs), keptMs: Number(r.kept_ms) };
  }).filter(Boolean);
}
