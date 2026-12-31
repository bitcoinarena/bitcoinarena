// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT READS BEFORE IT DRAWS A FOUNDING UNDER PRESSURE (spec §23A.3a, kanban #993/#1023): B*_net from the federation records in
// force at trigger_height - 12, or null.
//
//   BONDS      the census at trigger_height, as the draw reads it; only the federations it names are read here
//   RECORDS    not "the newest I hold": each federation's records at or below that height, from this seat and every seat it can reach,
//              each verified at threshold against the census at the record's own height. The highest verified one is used. A record
//              cannot be forged, so a seat that hides one changes nothing when another seat has it
//   ONLY A RECORD COUNTS  a federation with no verified record at that height is left out and holds nothing back (kanban #1025): a made-up
//              id in an advert never has one, and a federation younger than 12 blocks held no reserve then. No record of any is no pressure
//   NOT YET    only this seat's own unread chain: a record it was given and cannot check, for want of the census at the record's height,
//              throws, and the seat starts no founding yet. It is not left out
//   THE BAND   foundingPressureBond, on those records alone; never capacityBand's `was` or network.band
//
// What is left: a record that reaches some seats late gives them another B*_net. The founding's id covers it, so they name another founding
// and it goes void. It cannot seat anyone wrongly.
import { schnorr } from './schnorr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { foundingPressureBond } from '../../arena-protocol/src/capacity.js';
import { foundingRecordHeight } from '../../arena-protocol/src/guardian-founding.js';
import { decodeFederationRecord, highestVerified, splitSignedRecord, verifyFederationRecord, loadReserveOf } from '../../arena-protocol/src/federation-record.js';
import { federationsOf, MIRROR_ROWS_PER_ANSWER, MIRROR_CENSUS_PER_ANSWER, MIRROR_CENSUS_PER_PASS } from './federation-records.js';
import { answersUpTo } from './peer-read.js';
import { guardianNodesOf, guardianCensus, pinnedThreshold } from '../../arena-protocol/src/known-federations.js';

/** How many seats are asked at a time, and how long each has. */
const ASK_AT_ONCE = 8, ASK_MS = 8000;
const decodes = (hex) => { try { return decodeFederationRecord(splitSignedRecord(fromHex(String(hex))).body); } catch { return null; } };
export { highestVerified };

/**
 * `point` this network's FOUNDING_PRESSURE_HEIGHT; `held(fidHex, height)` this seat's record in force there, hex or null; `seats()` the seats'
 * base URLs; `censusAt(height)` the census entries there or null; `inviteFederationId`, `networkId`, `verify` as verifyFederationRecord takes
 * them. Answers an async ({ height, entries }) -> B*_net or null, for createFoundingSeat's pressureBondAt; it throws only while this seat's
 * chain is unread. An answer is kept per trigger height: a seat that started a founding again in the same trigger must not name another one.
 */
export function foundingPressureReader({ point, bandPoint = undefined, bondMinGuardian, held = () => null, seats = () => [], censusAt, inviteFederationId, networkId = null, fetcher = fetch,
  nodesOf = guardianNodesOf,
  verify = (s, m, k) => { try { return schnorr.verify(s, m, k); } catch { return false; } } }) {
  const answers = new Map();
  // ONE SEAT'S ANSWER IS NOT A LIST OF CHAIN READS (kanban #4616, the #1818/#2339 rule of the /federations mirror): a record's height is its
  // own, unsigned word, and censusAt derives a whole census from the chain. One seat answering 150 unsigned records of a real federation at
  // 150 heights made this seat read 151 censuses before any signature was looked at, and one such record at a height whose census is not
  // read threw "no draw yet" on every try. Now: the answer is read up to PEER_ANSWER_BYTES (answersUpTo), at most MIRROR_ROWS_PER_ANSWER
  // rows of a federation from one seat, each kept only if it stands against its own guardian list first (every signature and the threshold,
  // bonds not: cheap, junk stops here), and a seat's records reach the chain at most MIRROR_CENSUS_PER_ANSWER new heights, the pass
  // MIRROR_CENSUS_PER_PASS (this seat's own records are not counted), newest first. Only such a record whose census is unread holds the draw
  const capped = answersUpTo((...a) => fetcher(...a));
  // A LISTED FEDERATION'S RECORD COUNTS ONLY ON ITS OWN GUARDIAN NODES' ENTRIES AND TO ITS PINNED THRESHOLD (kanban #8022), as a kept record
  const judged = (fid, hex, census) => {
    const v = verifyFederationRecord(fromHex(hex), { census: guardianCensus(fid, census, nodesOf), verify, inviteFederationId, networkId, bandPoint });
    const need = pinnedThreshold(fid, nodesOf);
    return v.ok && need !== null && v.signers < need ? { ok: false, why: `${v.signers} of them signed it, and this federation needs ${need}` } : v;
  };
  const selfStands = (hex, r) => {
    if (!Array.isArray(r.guardians)) return false;
    const own = r.guardians.map((g) => ({ pubkey: g.nodePubkey, advert: { guardianOf: [{ federationId: r.federationId, guardianKey: g.peerKey }] } }));
    try { return judged(r.federationId, hex, own).ok; } catch { return false; }
  };
  // found: federation -> record hex -> { r, own, bases }
  async function asked(height, fids) {
    const list = [...new Set((seats() || []).map((u) => String(u).replace(/(?<!\/)\/+$/, '')))];
    const found = new Map(fids.map((f) => [f, new Map()]));
    const note = (f, hex, base) => {
      const had = found.get(f);
      const x = had.get(hex);
      if (x) { if (base === null) x.own = true; else x.bases.add(base); return; }
      const r = decodes(hex);
      if (!r || toHex(r.federationId) !== f || r.height > height) return;   // only what the height allows, whoever sent it
      if (base !== null && !selfStands(hex, r)) return;
      had.set(hex, { r, own: base === null, bases: new Set(base === null ? [] : [base]) });
    };
    for (const f of fids) { const own = held(f, height); if (own) note(f, String(own).toLowerCase(), null); }
    const one = async (base) => {
      try {
        const r = await capped(`${base}/federation-records-at?height=${height}&federations=${fids.join(',')}`, { signal: AbortSignal.timeout(ASK_MS) });
        if (!r.ok) return;
        const j = await r.json();
        const rows = Array.isArray(j && j.records) ? j.records : [];
        const per = new Map();
        for (const x of rows) {
          const f = String(x && x.federation).toLowerCase();
          if (!found.has(f) || !x.record || typeof x.record !== 'string') continue;
          const n = per.get(f) || 0;
          if (n >= MIRROR_ROWS_PER_ANSWER) continue;
          per.set(f, n + 1);
          note(f, x.record.toLowerCase(), base);
        }
      } catch { /* a seat out of reach: the others */ }
    };
    for (let i = 0; i < list.length; i += ASK_AT_ONCE) await Promise.all(list.slice(i, i + ASK_AT_ONCE).map(one));
    return found;
  }
  return async function pressureBondAt({ height, entries }) {
    const at = foundingRecordHeight(height, point);
    if (at === null) return null;
    if (answers.has(height)) return answers.get(height);
    const fids = federationsOf({ entries }).map(toHex).sort();
    if (!fids.length) { answers.set(height, null); return null; }
    const found = await asked(at, fids);
    const census = new Map();
    const censusOf = (h) => { if (!census.has(h)) census.set(h, Promise.resolve().then(() => censusAt(h)).catch(() => null)); return census.get(h); };
    // the census reads a pass allows (kanban #4616): this seat's own records' heights first and free, then newest first, a height new to the
    // pass charged to one seat that sent it with room left
    const byBase = new Map(); let newHeights = 0;
    const mayRead = (x) => {
      const h = x.r.height;
      if (census.has(h) || x.own) return true;
      if (newHeights >= MIRROR_CENSUS_PER_PASS) return false;
      for (const b of x.bases) {
        const n = byBase.get(b) || 0;
        if (n < MIRROR_CENSUS_PER_ANSWER) { byBase.set(b, n + 1); newHeights++; return true; }
      }
      return false;
    };
    for (const fid of fids) for (const x of found.get(fid).values()) if (x.own) censusOf(x.r.height);   // shared by any seat's record there
    const federations = [];
    for (const fid of fids) {
      const good = [];
      const rows = [...found.get(fid).entries()].sort((p, q) => (q[1].own - p[1].own) || (q[1].r.height - p[1].r.height));
      for (const [hex, x] of rows) {
        if (!mayRead(x)) continue;   // past this pass's census reads: not checked, not counted
        const entriesThere = await censusOf(x.r.height);
        if (!entriesThere) throw new Error(`the census at ${x.r.height} is not read yet, so a record of federation ${fid.slice(0, 16)} cannot be checked: no draw yet`);
        const v = judged(fromHex(fid), hex, entriesThere);
        if (v.ok) good.push(v);
      }
      const best = highestVerified(good);
      if (!best) continue;
      federations.push({ federation: fid, status: best.status, nominal: best.record.nominal, reserveSats: loadReserveOf(best.record), exposureCapSats: best.record.exposureCapSats, band: best.record.capacityBand || null });
    }
    const bond = federations.length ? foundingPressureBond({ federations, bondMinSats: bondMinGuardian }) : null;
    answers.set(height, bond);
    return bond;
  };
}
