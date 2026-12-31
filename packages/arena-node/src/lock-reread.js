// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HEAD-TO-HEAD ROUND'S LOCKS ARE READ AGAIN BEFORE ITS ENTRY CLOSE (kanban #7411): from 60 s to 20 s before the close a seat asks the federation for the locks of the entries it counted,
// and leaves an entry out of its lock-set view when one is gone or has fewer blocks left than the settlement needs. Without an answer it asks again until the 20 s.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeEntryContract, entryFederation } from '../../arena-protocol/src/contracts.js';
import { lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { lockOutlivesRound } from '../../arena-protocol/src/lock-outlives.js';

export const REREAD_OPENS_BEFORE_MS = 60000, REREAD_ENDS_BEFORE_MS = 20000, REREAD_EVERY_MS = 10000;
const KEPT = 4096;
const outpointOf = (s) => { const [txid, idx] = String(s).split(':'); return { txid: fromHex(txid), outIdx: BigInt(idx) }; };

/** `portOf(federation id)` the federation's port, a promise. -> { again(rid, contract), leftOut(entry hex) -> why | null } */
export function lockReread({ round, portOf, log = () => {} }) {
  const out = new Map(), asked = new Map();       // entry hex -> why it is left out (null: its locks stand); round hex -> { atMs, running }
  const keep = (map, k, v) => { map.delete(k); map.set(k, v); if (map.size > KEPT) map.delete(map.keys().next().value); };
  /** null: the lock stands, a string: why not; throws when the federation did not answer. */
  const lockFault = async (contract, port, kind, lock) => {
    const fields = lockFieldsFromJson(lock.fields), st = await (fields.arena ? port.arenaStatus(outpointOf(lock.outpoint)) : port.status(outpointOf(lock.outpoint)));
    if (!st || !Number.isInteger(st.blockCount)) throw new Error('the federation named no block height');
    if (!st.stored) return `its ${kind} lock is no longer in the federation`;
    const lasts = lockOutlivesRound(contract, { blocksLeft: fields.expiration - st.blockCount, nowMs: round.now() });
    return lasts.ok ? null : `its ${kind} lock ${lasts.why}`;
  };
  const again = async (rid, contract) => {
    const now = Number(round.now()), left = Number(contract.entryCloseMs) - now, k = toHex(rid), was = asked.get(k);
    if (left > REREAD_OPENS_BEFORE_MS || left <= REREAD_ENDS_BEFORE_MS || (was && (was.running || now - was.atMs < REREAD_EVERY_MS))) return;
    const me = { atMs: now, running: true };
    keep(asked, k, me);
    try {
      await Promise.all(round.entriesOf(rid).map(async ({ entryId }) => {
        const e = toHex(entryId);
        if (out.has(e) || !round.stakeSeen(entryId)) return;
        try {
          const fed = entryFederation(contract, decodeEntryContract(round.entry(entryId)));
          const port = fed.ok ? await portOf(fed.federationId) : null;
          if (!port) return;
          let why = null;
          for (const [kind, lock] of [['stake', round.stakeLock(entryId)], ['fee', round.feeLock(entryId)]]) if (lock && !why) why = await lockFault(contract, port, kind, lock);
          if (Number(contract.entryCloseMs) <= Number(round.now())) return;     // an answer after the close changes no view
          keep(out, e, why);
          if (why) log(`[lock-set] ${k.slice(0, 16)}: entry ${e.slice(0, 16)} is left out of this seat's view: ${why}`);
        } catch { /* no answer: unknown, the entry stays; asked again */ }
      }));
    } finally { me.running = false; }
  };
  return { again, leftOut: (entryHex) => out.get(String(entryHex)) || null };
}
