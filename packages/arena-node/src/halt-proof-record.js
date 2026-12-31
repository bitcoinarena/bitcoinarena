// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The record a halt proof is checked against, taken from what the seats list (kanban #3901, #8030): handed everything it asks, so it runs without a seat or a chain.
import { verifyFederationRecord, splitSignedRecord, federationRecordId } from '../../arena-protocol/src/federation-record.js';
import { guardianCensus, pinnedThreshold, guardianNodesOf } from '../../arena-protocol/src/known-federations.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { networkOf } from '../../arena-protocol/src/constants.js';

/**
 * THE LISTED RECORD OF `fid`, CHECKED. `rows` the seats' liquidation listings of it, `seatCount` how many seats there are; `keysOf(bytes)` the guardian keys held of
 * the federation (bytes: the copy presented, a source for them), `censusAt(height)` this arbiter's own census { ok, entries, why }. Answers { ok: true, record } or
 * { ok: false, why }.
 * OF A LISTED FEDERATION only its guardians' census entries count and its pinned threshold holds, as for a signed HALTED record (verifyHaltRecord, kanban #8027):
 * a census entry names its guardian key by its own word, and the record taken here is whose spent sets count (kanban #8030). OF A FEDERATION WITHOUT A LIST no record
 * is taken, but on regtest (kanban #8027, ruling 23927); a `networkId` of null is not regtest.
 */
export async function checkListedHaltRecord(fid, rows, { seatCount, keysOf, censusAt, inviteFederationId, networkId = null, verify, nodesOf = guardianNodesOf }) {
  // BY THE RECORD'S BODY, NOT ITS BYTES: each seat keeps the signatures it gathered, so one record is listed under several signature sets (measured on the devnet,
  // kanban #3901: 14 seats, 14 byte strings of one body) - the body a strict majority lists, held by the first of its copies that stands here
  const bodies = new Map();
  for (const l of rows) {
    const h = typeof l.record === 'string' ? l.record.toLowerCase() : '';
    if (!h) continue;
    let id; try { id = toHex(federationRecordId(splitSignedRecord(fromHex(h)).record)); } catch { continue; }
    if (!bodies.has(id)) bodies.set(id, { n: 0, copies: [] });
    const b = bodies.get(id); b.n += 1; if (!b.copies.includes(h)) b.copies.push(h);
  }
  const [, best] = [...bodies.entries()].sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))[0] || [null, null];
  if (!best || best.n < Math.floor(Math.max(seatCount, rows.length) / 2) + 1) return { ok: false, why: 'no record of that federation is listed by a strict majority of the seats' };
  let v = null, why = 'no copy of it stands';
  for (const h of best.copies) {
    const bytes = fromHex(h);
    const r = splitSignedRecord(bytes).record;
    if (toHex(r.federationId) !== fid) return { ok: false, why: 'the record the seats list is another federation\'s' };
    if (!nodesOf(fid) && networkOf(networkId) !== 'regtest') return { ok: false, why: 'no list of that federation\'s guardians is held here: no halt record can be checked' };
    const keys = await keysOf(bytes);
    if (!keys) { why = 'this arbiter holds no guardian keys of that federation'; continue; }
    const at = await censusAt(r.height);
    if (!at.ok) { why = `no census at ${r.height}: ${at.why}`; continue; }
    const got = verifyFederationRecord(bytes, { census: guardianCensus(fid, at.entries, nodesOf), verify, inviteFederationId, networkId, guardianKeys: keys });
    // a listed federation's record that fails here is not its guardians' as far as this arbiter sees; no other body is tried: a minority's record settles nothing
    if (!got.ok) { why = `the record does not stand${nodesOf(fid) ? ' on its pinned guardians' : ''}: ${got.why}`; continue; }
    const need = pinnedThreshold(fid, nodesOf);
    if (need !== null && got.signers < need) { why = `${got.signers} of its pinned guardians signed it, and this federation needs ${need}`; continue; }
    v = got; break;
  }
  if (!v) return { ok: false, why };
  return { ok: true, record: v.record };
}
