// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY A THRESHOLD OF LOCK-SET VIEWS NAMES, CHECKED BY THIS SEAT AT ITS FEDERATION (version 40, kanban #4201, rulings #4428 / #4431 (d)).
// The views are the time evidence (5 of 7 signed views = seen before the close by at least f + 1 honest seats), so this is existence and fields
// only: the entry (held here, or from a peer - its bytes hash to the id and name the round) and its stake and fee contracts at the entry's
// federation exactly as the entry names them (arenaLockStands: contract id, expiration, fallback, amount, keys, lock form; stockLockStands for a round
// on the stock contract, kanban #7116), the fields from any peer's GET /order-locks. The funding session is not read. LockSetBook's verifyEntry: true / false (the federation was asked and no peer's
// fields are a lock it holds as named) / null (no entry or no fields reached, or no federation port: asked again).
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeEntryContract, entryId as idOfEntry, entryFederation } from '../../arena-protocol/src/contracts.js';
import { lockFieldsFromJson, arenaLockStands, stockLockStands } from './stake-lock-signer-node.js';
import { peerBody, peerJsonUpTo } from './peer-body.js';
import { entryReadBytes } from '../../arena-protocol/src/audit-answers.js';
import { LOCKS_MAX_BYTES } from './entry-relay.js';

const PEER_MS = 3000;   // one peer's answer (entry or locks)

// `decode`, `idOf`, `federationOf`, `fieldsOf` and `lockStands` are the protocol's own; a test hands simpler ones.
// `claimKeyOf(rid)`: the round's claim key (33 bytes), which a stock lock names
export function lockSetEntryCheck({ round, peersOf, portOf, claimKeyOf = () => null, fetchFn = (u, o) => fetch(u, o), lockStands = arenaLockStands,
  decode = decodeEntryContract, idOf = idOfEntry, federationOf = entryFederation, fieldsOf = lockFieldsFromJson }) {
  const get = (u) => fetchFn(u, { signal: AbortSignal.timeout(PEER_MS) });
  const drop = async (r) => { try { await r.body?.cancel(); } catch { /* gone */ } };
  return async (rid, c, entryHex) => {
    const eid = fromHex(entryHex), peers = (peersOf(rid) || []).map((p) => String(p).replace(/(?<!\/)\/+$/, ''));
    let entry = null;
    try { const held = round.entry(eid); if (held) entry = decode(held); } catch { entry = null; }
    for (const base of entry ? [] : peers) {
      try {
        const r = await get(`${base}/entry?id=${entryHex}`);
        if (!r.ok) { await drop(r); continue; }
        const e = decode(new Uint8Array(await peerBody(r, entryReadBytes())));
        if (toHex(idOf(e)) === entryHex && toHex(e.roundId) === toHex(rid)) { entry = e; break; }
      } catch { /* the next peer */ }
    }
    if (!entry) return null;
    if (entry.stakeMsat === 0n) return true;
    const fed = federationOf(c, entry);
    if (!fed.ok) return false;
    const port = await portOf(fed.federationId);
    if (!port) return null;
    const zero = (o) => !o || !o.txid || o.txid.every((b) => b === 0);
    if (zero(entry.stakeLockOutpoint)) return false;
    const fee = !zero(entry.feeLockOutpoint);
    let asked = false, unsure = false;   // unsure: a lock handed here this seat could not check for a moment - no `false` then, asked again
    // null from arenaLockStands is "not an Arena round: check it as a stock lock", never a refusal (kanban #7116)
    const stands = async (kind, fields, outpoint) => {
      const q = { contract: c, entry, kind, fields, outpoint, port, federationId: fed.federationId };
      return (await lockStands(q)) ?? stockLockStands({ ...q, claimPk: claimKeyOf(rid) });
    };
    for (const base of peers) {
      let locks = null;
      try { const r = await get(`${base}/order-locks?entry=${entryHex}`); if (!r.ok) { await drop(r); continue; } locks = await peerJsonUpTo(r, LOCKS_MAX_BYTES); } catch { continue; }
      if (!locks || !locks.stake || (fee && !locks.fee)) continue;
      let stakeF, feeF = null;
      try { stakeF = fieldsOf(locks.stake); if (fee) feeF = fieldsOf(locks.fee); } catch { continue; }   // junk fields: that peer's
      try {
        const st = await stands('stake', stakeF, entry.stakeLockOutpoint);
        if (!st) { unsure = true; continue; }
        asked = true;
        if (!st.ok) continue;
        if (fee) {
          const fe = await stands('fee', feeF, entry.feeLockOutpoint);
          if (!fe) { unsure = true; continue; }
          if (!fe.ok) continue;
        }
        return true;
      } catch (e) { if (!e || !e.ofFields) unsure = true; }   // the federation not reached (fields it cannot read are that peer's): the next peer's
    }
    return asked && !unsure ? false : null;
  };
}
