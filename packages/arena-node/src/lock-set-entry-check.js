// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// AN ENTRY A THRESHOLD OF LOCK-SET VIEWS NAMES, CHECKED BY THIS SEAT AT ITS FEDERATION (version 40, kanban #4201, rulings #4428 / #4431 (d)).
// The views are the time evidence (5 of 7 signed views = seen before the close by at least f + 1 honest seats), so this is existence and fields
// only: the entry (held here, or from a peer - its bytes hash to the id and name the round) and its stake and fee contracts at the entry's
// federation exactly as the entry names them (arenaLockStands: contract id, expiration, fallback, amount, keys, lock form), the fields from any
// peer's GET /order-locks. The funding session is not read. LockSetBook's verifyEntry: true / false (the federation was asked and no peer's
// fields are a lock it holds as named) / null (no entry or no fields reached, or no federation port: asked again).
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeEntryContract, entryId as idOfEntry, entryFederation } from '../../arena-protocol/src/contracts.js';
import { lockFieldsFromJson, arenaLockStands } from './stake-lock-signer-node.js';
import { peerBody, peerJsonUpTo } from './peer-body.js';
import { entryReadBytes } from '../../arena-protocol/src/audit-answers.js';
import { LOCKS_MAX_BYTES } from './entry-relay.js';

const PEER_MS = 3000;   // one peer's answer (entry or locks)

// `decode`, `idOf`, `federationOf`, `fieldsOf` and `lockStands` are the protocol's own; a test hands simpler ones
export function lockSetEntryCheck({ round, peersOf, portOf, fetchFn = (u, o) => fetch(u, o), lockStands = arenaLockStands,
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
    let asked = false;
    for (const base of peers) {
      let locks = null;
      try { const r = await get(`${base}/order-locks?entry=${entryHex}`); if (!r.ok) { await drop(r); continue; } locks = await peerJsonUpTo(r, LOCKS_MAX_BYTES); } catch { continue; }
      if (!locks || !locks.stake || (fee && !locks.fee)) continue;
      let stakeF, feeF = null;
      try { stakeF = fieldsOf(locks.stake); if (fee) feeF = fieldsOf(locks.fee); } catch { continue; }   // junk fields: that peer's
      try {
        const st = await lockStands({ contract: c, entry, kind: 'stake', fields: stakeF, outpoint: entry.stakeLockOutpoint, port, federationId: fed.federationId });
        asked = true;
        if (!st || !st.ok) continue;
        if (fee) {
          const fe = await lockStands({ contract: c, entry, kind: 'fee', fields: feeF, outpoint: entry.feeLockOutpoint, port, federationId: fed.federationId });
          if (!fe || !fe.ok) continue;
        }
        return true;
      } catch { /* the federation not reached on this one: the next peer's */ }
    }
    return asked ? false : null;
  };
}
