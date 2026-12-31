// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE ONE GRID OF A DAY (kanban #6108, #6705). Per game family, line, day and role every seat takes the same posting: the order is the
// poster's own (duty.js dutyDrawOrder over the network's census at the day's anchor - nothing a series names itself), then height, then the
// place in the block; only postings below the role's beacon block B; and it is fixed from D = B + 5 on.
import { dutyDrawOrder, anchorHeight, DUTY_DAY_MS, dutyMarkerAmong, familyDutyItemsOf, DUTY_PROOF_APP_NAMES, DUTY_BACKUP_COMMITTEE_LEAD_MS, itemTag } from '../../arena-protocol/src/duty.js';
import { medianTimePast, beaconFromChain } from '../../arena-protocol/src/beacon.js';
import { blockHashOf } from '../../arena-protocol/src/chain.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { gameListing } from '../../arena-protocol/src/game-listing.js';
import { templateShapeOf } from './duty-guard.js';

export const DAY_DEPTH = 6;
// a day of `dayMs`: the UTC day, or a regtest network's shorter one (duty-guard.js dayClockOf)
const slotOf = (ms, dayMs) => Math.floor(Number(ms) / dayMs);

/**
 * postings: { txid, height, pos, role, slot, startMs, creator, signed, dead, late, covers }. `entries`: the census at the day's anchor, null
 * where it (or the anchor) cannot be read. `beaconHeight`: B, null while no block is it.
 * -> { state: 'none' | 'wait' | 'open' | 'final', counts, ranked }
 */
export function gridOfDay({ postings, role, slot, networkId, entries, tip, beaconHeight = null, depth = DAY_DEPTH, dayMs = DUTY_DAY_MS }) {
  if (!entries) return { state: 'wait', counts: null, ranked: [] };
  const rank = new Map(dutyDrawOrder({ networkId, slot, entries }).map((k, i) => [toHex(k), i]));
  const ranked = postings.filter((p) => p.role === role && p.signed && p.slot === slot && slotOf(p.startMs, dayMs) - 1 === slot && !p.dead && !p.late && p.covers && rank.has(p.creator)
    && (beaconHeight === null || p.height < beaconHeight) && (role !== 'backup' || rank.get(p.creator) >= 1))
    .map((p) => ({ ...p, rank: rank.get(p.creator) })).sort((a, b) => a.rank - b.rank || a.height - b.height || a.pos - b.pos || (a.out || 0) - (b.out || 0));
  const deep = beaconHeight !== null && tip >= beaconHeight + depth - 1;
  return { state: deep ? (ranked.length ? 'final' : 'none') : 'open', counts: ranked[0] || null, ranked };
}

/**
 * THE CENSUS THE DAY'S ORDER IS DRAWN OVER, as the poster reads it (duty-day.js orderOf): `ballot.censusEntriesAt` at the day's anchor, the
 * network's own census at its own minimum. `read({ slot, view, tip })` -> { anchor, entries }, or null: the view does not reach the anchor,
 * or the census cannot be read - then nothing of the day is decided. Kept per anchor block, so a reorg of it reads again.
 * `at({ height, view })` -> the same census at a block of the view, kept the same way (the one a series names, kanban #6705), or null.
 */
export function dayOrderReader({ ballot, network, keep = 64, backMs: ownBackMs = undefined }) {
  const kept = new Map();   // anchor:hash -> entries
  async function at({ height, view }) {
    const net = typeof network === 'function' ? network() : null, block = view && view.blocks && view.blocks[height - view.firstHeight];
    if (!net || !ballot || typeof ballot.censusEntriesAt !== 'function' || !block || !block.header) return null;
    const key = `${height}:${toHex(blockHashOf(block.header))}`;
    if (!kept.has(key)) {
      let entries = null;
      try { entries = await ballot.censusEntriesAt(net, height); } catch { return null; }
      if (!entries || !entries.length) return null;
      kept.set(key, entries);
      while (kept.size > keep) kept.delete(kept.keys().next().value);
    }
    return kept.get(key);
  }
  async function read({ slot, view, dayMs = DUTY_DAY_MS, backMs = ownBackMs }) {
    const net = typeof network === 'function' ? network() : null;
    if (!net || !ballot || typeof ballot.censusEntriesAt !== 'function' || !view || !view.blocks || !view.blocks.length) return null;
    const headers = view.blocks.map((b) => b.header), first = view.firstHeight;
    const mtpAt = async (h) => { const m = medianTimePast(headers, first, h); return m === null ? -1 : m; };
    const anchor = await anchorHeight(slot, { mtpAt, tip: first + headers.length - 1, low: first + 11, slotMs: dayMs, ...(backMs === undefined ? {} : { backMs }) });
    // an anchor at the view's lowest block may be older than the view (as in the poster)
    if (anchor === null || (anchor <= first + 11 && first > 0)) return null;
    const entries = await at({ height: anchor, view });
    return entries && { anchor, entries };
  }
  return { read, at };
}

// HOW FAR BELOW THE DAY'S ANCHOR THE CENSUS HEIGHT A GRID NAMES MAY LIE (ruling on kanban #6108)
export const CENSUS_BEHIND_ANCHOR = 12;

/**
 * DOES A SERIES COVER ITS WHOLE DAY, as the poster writes a primary or a backup (duty-day.js): `contract` the series' own times, count, stake,
 * bond_min and census height; `shape` the game's (duty-guard.js dayShape / templateShapeOf); `leadMs` the committee's lead before the day;
 * `stakes` (msat) the ones its template names; `listed` its version listed; `floorSats` the bond_min in force (null: none); `anchor` the
 * day's anchor height; `height` the posting's own, above the census it names (not given: not asked). A grid of fewer rounds does not count like a day's. Emergency, upgrade and late grids are not asked this.
 */
export function coversDay({ contract: c, slot, shape, leadMs, stakes, listed, floorSats, anchor, height = null, dayMs = DUTY_DAY_MS }) {
  const start = (slot + 1) * dayMs, period = Number(shape.periodMs);
  const count = Math.min(Math.floor(dayMs / period), Number(shape.perDay) || Infinity);
  return !!listed && Number(c.startTimeMs) === start && Number(c.seriesPeriodMs) === period && Number(c.seriesCount) === count
    && Number(c.entryCloseMs) - start === Number(shape.entryAfterStartMs) && Number(c.committeeTimeMs) === start - leadMs
    && stakes.includes(BigInt(c.stakeMsat)) && (floorSats === null || BigInt(c.bondMinSats) >= floorSats)
    && c.censusHeight >= anchor - CENSUS_BEHIND_ANCHOR && (height === null || c.censusHeight < height);
}

/**
 * A POSTING'S PLACE IN ITS DAY, by the marker the poster writes (kanban #7969): `marks` its day markers (duty.js dayMarkersOf), `manifest` its own
 * game's. The items are the poster's: the three apps' and every shape of the game's own family (familyDutyItemsOf), each with its emergency and
 * late item. -> { role: 'primary' | 'backup' | 'emergency' | 'late', slot, item }, or null: no marker of an item of that game.
 */
export function placeOfPosting(marks, manifest = null) {
  const family = familyDutyItemsOf(manifest);
  const ofGame = (app) => !manifest || typeof manifest.gameName !== 'string' || DUTY_PROOF_APP_NAMES[app] === undefined || DUTY_PROOF_APP_NAMES[app] === manifest.gameName;
  for (const m of marks || []) {
    const d = dutyMarkerAmong([m], family);
    if (d) { if (!ofGame(d.app.replace(/-day$/, ''))) continue; return { role: d.kind === 'B' ? 'backup' : d.emergency ? 'emergency' : 'primary', slot: d.slot, item: d.family ? d.app : `${d.app}-day` }; }
    if (m.kind === 'B') continue;
    const plain = [...Object.keys(DUTY_PROOF_APP_NAMES).filter(ofGame).map((a) => `${a}-day`), ...[...family.values()].filter((f) => !f.emergency).map((f) => f.item)];
    const late = plain.find((item) => toHex(itemTag(`${item}-late`)) === m.tag);
    if (late) return { role: 'late', slot: m.slot, item: late };
  }
  return null;
}

/** An emergency, an upgrade and a repeat of either are one kind: at most this many a day (ruling on kanban #6108). */
export const DAY_EMERGENCY_CAP = 3;

/**
 * WHAT A SEAT DROPS OF ONE LINE OF A DAY. `rows`: a posting per series { k, txid, height, pos, out (its output in the transaction), perTx, role ('primary' |
 * 'backup' | 'emergency' | 'late' | null: no marker of its own game), item, slot, startMs, creator, signed, dead, late, covers, refused, undrawn }; `covers`
 * or `dead` null: not known yet. `beaconOf(role)` the height of that role's beacon block, null while none is it. `soundOf(row)`: may this one be the
 * day's (its census the chain's, its bond_min the one in force) - true, false, or null: not known; asked of the one that would count alone, and
 * of every emergency.
 * `soughtTo`: up to which height every series of the line without a posting was looked for: before a role's fixed height it may still turn up.
 * -> { state, counts: { primary, backup }, drop: [{ row, by, height }], unread: the row whose soundOf held a role back }; a drop is tied to the block at
 * `height`. A posting is dropped only beside one that counts and is fixed; a refused one, one with a seated round, an undrawn or unsound emergency
 * (#7703, #6705) and a late day's are never dropped here. ONE TRANSACTION KEEPS AS MANY SERIES OF A LINE AS THE POSTER WRITES (`perTx`: 1, legacy Rock Paper Scissors 2),
 * first by output order: a node's one posting is not ten tries.
 */
export function decideLine({ rows, slot, networkId, entries, tip, beaconOf, seated = new Set(), depth = DAY_DEPTH, dayMs = DUTY_DAY_MS, soundOf = () => true, soughtTo = Infinity }) {
  const drop = [], counts = { primary: null, backup: null };
  let unread = null;
  if (!entries || rows.some((r) => !r.refused && (r.covers === null || r.dead === null))) return { state: 'wait', counts, drop, unread };
  const live = rows.filter((r) => !r.refused), mayGo = (r) => !seated.has(r.txid);
  const fixed = [];   // the primaries that are fixed, one per item
  for (const item of [...new Set(live.map((r) => r.item).filter(Boolean))].sort()) {
    const of = live.filter((r) => r.item === item);
    for (const role of ['primary', 'backup']) {
      const beaconHeight = beaconOf(role), g = gridOfDay({ postings: of, role, slot, networkId, entries, tip, beaconHeight, depth, dayMs });
      if (g.state !== 'final' || soughtTo < beaconHeight + depth - 1) continue;
      let best = null;
      for (const row of g.ranked) {
        const sound = soundOf(row);
        if (sound === false) continue;
        if (sound === true) best = row; else unread = unread || row;
        break;
      }
      if (!best) continue;
      counts[role] = counts[role] || best;
      if (role === 'primary') fixed.push({ row: best, height: beaconHeight });
      const kept = new Set(g.ranked.filter((r) => r.txid === best.txid && (r.k === best.k || r.out > best.out)).slice(0, best.perTx || 1).map((r) => r.k));
      for (const row of of) if (row.role === role && !kept.has(row.k) && mayGo(row)) drop.push({ row, by: best, height: beaconHeight });
    }
    // THREE EMERGENCY GRIDS A DAY, of nodes of the day's census and sound ones only; each node's first before anyone's second, then the place in
    // the chain (kanban #6705): one node's three do not push out another's. The others go once all that stay are deep
    const bonded = new Set(dutyDrawOrder({ networkId, slot, entries }).map((k) => toHex(k)));
    const good = of.filter((r) => r.role === 'emergency' && r.signed && r.slot === slot && slotOf(r.startMs, dayMs) - 1 === slot && !r.dead && !r.late && r.undrawn !== true && bonded.has(r.creator))
      .sort((a, b) => a.height - b.height || a.pos - b.pos || (a.out || 0) - (b.out || 0));
    const deep = (r) => tip >= r.height + depth - 1 && soughtTo >= r.height + depth - 1;
    if (!good.some((r) => r.undrawn === null)) {
      const sound = [];
      let known = true;
      for (const row of good) {
        const s = soundOf(row);
        if (s === true) sound.push(row);
        else if (s !== false) { unread = unread || row; known = false; break; }
      }
      if (!known) continue;
      const nth = new Map(), of1 = new Map();   // txid -> which of its creator's postings it is
      for (const row of sound) if (!nth.has(row.txid)) { of1.set(row.creator, (of1.get(row.creator) || 0) + 1); nth.set(row.txid, of1.get(row.creator)); }
      const held = new Set([...nth.keys()].sort((a, b) => nth.get(a) - nth.get(b)).slice(0, DAY_EMERGENCY_CAP));   // a stable sort: the chain's order within one n
      const last = sound.filter((r) => held.has(r.txid)).at(-1);   // the highest of those that stay
      for (const row of sound) {
        const same = sound.filter((r) => r.txid === row.txid);
        if (!held.has(row.txid)) { if (deep(last) && mayGo(row)) drop.push({ row, by: last, height: last.height }); }
        else if (same.indexOf(row) >= (row.perTx || 1) && deep(row) && mayGo(row)) drop.push({ row, by: same[0], height: row.height });
      }
    }
  }
  // WITHOUT A MARKER OF ITS GAME a posting is nobody's day: it goes with the primary that is fixed
  if (fixed.length) for (const row of live) if (!row.role && mayGo(row)) drop.push({ row, by: fixed[0].row, height: fixed[0].height });
  return { state: fixed.length ? 'final' : unread ? 'wait' : 'open', counts, drop, unread };
}

/**
 * WHAT A SERIES' OWN FIELDS SAY OF ITS DAY, for decideLine: `x` the series, `place` its placeOfPosting, `manifest` its game's, `clock` the day's
 * (duty-guard.js dayClockOf), `anchor` and `entries` the day's (dayOrderReader), `named` the census at the height the series names: the poster picked
 * the game's version on that one, so `listed` is asked there (kanban #6705). -> { covers, judged }; covers null: all else fits and `named` is not read.
 * judged false: a game without a duty template names no stake and no shape, so only its times count beside creator and marker.
 */
export function coverOf({ x, place, manifest, clock, anchor, named = null, height = null }) {
  if (!place || (place.role !== 'primary' && place.role !== 'backup')) return { covers: false, judged: true };
  const { dayMs } = clock, leadMs = place.role === 'backup' ? DUTY_BACKUP_COMMITTEE_LEAD_MS : clock.committeeLeadMs;
  const duty = manifest && Array.isArray(manifest.duty) ? manifest.duty : [];
  if (!duty.length) { const start = (place.slot + 1) * dayMs; return { covers: Number(x.startTimeMs) === start && Number(x.committeeTimeMs) === start - leadMs, judged: false }; }
  const own = duty[Number((/-s(\d+)$/.exec(place.item) || [0, 0])[1])];
  const fits = !!own && coversDay({ contract: x, slot: place.slot, shape: templateShapeOf(own, { dayMs }), leadMs, stakes: own.stakesSat.map((v) => BigInt(v) * 1000n),
    listed: true, floorSats: null, anchor, height, dayMs });
  return { judged: true, covers: fits && (named ? gameListing(named, x.gameId).listed : null) };
}

/** How many series of one line the poster writes into one transaction: one, and of Rock Paper Scissors without a duty template two (duty-day.js tableFields). */
export const seriesPerTx = (manifest) => (manifest && manifest.gameName === DUTY_PROOF_APP_NAMES.rps && !(Array.isArray(manifest.duty) && manifest.duty.length) ? 2 : 1);

/** The height of a role's beacon block in `view`, null while none is it: the first block past the committee time the poster gives that role. */
export function dayBeaconHeight({ first, slot, role, clock, view }) {
  const at = (slot + 1) * clock.dayMs - (role === 'backup' ? DUTY_BACKUP_COMMITTEE_LEAD_MS : clock.committeeLeadMs);
  const b = beaconFromChain({ ...first, committeeTimeMs: BigInt(at), censusConfirmations: 1 }, { headers: view.blocks.map((x) => x.header), firstHeight: view.firstHeight });
  return b.ok ? b.height : null;
}
