// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT THE WALLET FRAME STILL HAS TO COLLECT (pocket mode). A paid entry's payout, its stake back and its refund go to a round key only the frame can make, and it
// collected only when a lobby asked; the lobby's list ends with its tab, so after a closed tab nobody asked and the money stayed in the federation. The frame keeps one row
// per funded entry itself - from before the notes leave until nothing more is owed - and collects by itself while it is open. A federation pays a contract out
// once, so two tabs collecting the same round do no harm.
import { decodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

export const DUE_PREFIX = 'arena.wallet.due.';
/** THE BOUND of the store: this many entries of one player at once (about 1 MB). Past it the oldest one gives way that is over (`nothing` below); with none like that no new pocket is
 *  funded - a row whose round may still owe money is never dropped for room. */
export const DUE_ROWS_MAX = 200;
/** A round without a settlement goes this long after its entry close, or twice the lock's span, once its lock is no longer held: the stake is back. */
export const DUE_NOTHING_MS = 7 * 86_400_000;
/** One nobody ever knew a lock of stays this long: a lobby that comes back within it may still hand the lock over (pocket.lock). */
export const DUE_NO_LOCK_MS = 60 * 86_400_000;
const DUE_BLOCK_MS = 600_000, DUE_AGAIN_MS = 60_000, DUE_AGAIN_MOST_MS = 600_000, DUE_DAY_MS = 86_400_000, DUE_OVER_AGAIN_MS = 6 * 3_600_000;

/** The rows over the login origin's `storage`, one key each, so two tabs never write over each other's. `player`: the player's key (hex) - only his rows are his to look at: another
 *  seed on this device makes other round keys, for which every round reads as paid out. */
export function frameDues({ storage, player, now = () => Date.now() }) {
  const mine = `${DUE_PREFIX}${String(player).slice(0, 16)}.`, all = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(Boolean);
  const keys = () => all().filter((k) => k.startsWith(DUE_PREFIX)), ridOf = (key) => key.slice(mine.length).split('.')[0], hasLock = (ridHex) => all().some((k) => k.startsWith('arena.lock.') && k.includes(ridHex));
  const next = new Map();   // key -> { atMs, tries }: this visit's pauses
  const drop = (key) => {
    const ridHex = ridOf(key); storage.removeItem(key); next.delete(key);
    if (!keys().some((k) => k.includes(ridHex))) for (const k of all()) if (k.startsWith('arena.') && k.includes(ridHex)) storage.removeItem(k);   // with the round's last row the notes kept for it
  };
  const self = {
    /** { key, order, contract, nothing, lookedMs }. `nothing`: over as far as anybody knows - 'back' its lock was known and is no longer held, 'none' nobody ever knew one. */
    rows: () => keys().filter((k) => k.startsWith(mine)).map((key) => { try { const r = JSON.parse(storage.getItem(key)); return { key, order: Number(r.order), found: r.found === true, contract: decodeRoundContract(fromHex(r.contract)), nothing: r.nothing || null, lookedMs: Number(r.lookedMs) || 0 }; } catch { return null; } }).filter(Boolean),
    /** Kept before any money of the entry leaves; false: this browser cannot keep it (full, or DUE_ROWS_MAX with nothing to give way). */
    keep(ridHex, order, contractHex, found = false) {   // `found`: entered in another browser, found by the scan (frame-earlier.js, kanban #6892); one this browser made itself stays its own
      const key = `${mine}${ridHex}.${order}`;
      try {
        if (storage.getItem(key) === null) {
          if (keys().filter((k) => k.startsWith(mine)).length >= DUE_ROWS_MAX) {
            // a lock handed over since the look that knew none is news: that row stays
            const over = self.rows().filter((r) => r.nothing === 'back' || (r.nothing === 'none' && !hasLock(ridOf(r.key)))).sort((a, b) => Number(a.contract.entryCloseMs) - Number(b.contract.entryCloseMs))[0];
            if (!over) return false; drop(over.key);
          }
          storage.setItem(key, JSON.stringify({ contract: String(contractHex), order, ...(found ? { found: true } : {}) }));
        }
        return storage.getItem(key) !== null;
      } catch { return false; }
    },
    /**
     * EVERY ROW WHOSE ENTRY IS CLOSED, COLLECTED: `collect({ contract, roundId, order })` -> { collected, final, nothing, lock, asked }: `final` the look before it found nothing more owed;
     * `nothing` no lock held and no payout known, and the seats say the round has no settlement; `lock` a lock of it was named or kept; `asked` its seats really answered where a lock is.
     * A row goes only on such a word; one that could not be looked at stays, however old. One that is over is looked at every six hours only.
     */
    async run(collect, looked = null) {
      for (const { key, contract, order, nothing, lookedMs, found } of self.rows()) {
        const close = Number(contract.entryCloseMs), p = next.get(key) || { atMs: 0, tries: 0 }, known = hasLock(ridOf(key));
        if (now() < close || now() < p.atMs || (nothing && !(nothing === 'none' && known) && now() - lookedMs < DUE_OVER_AGAIN_MS)) continue;
        next.set(key, { tries: p.tries + 1, atMs: now() + Math.min(DUE_AGAIN_MOST_MS, DUE_AGAIN_MS * (p.tries + 1)) });
        let got; try { got = await collect({ contract, roundId: roundId(contract), order }); } catch { continue; }
        if (found && looked && looked(ridOf(key), order, got)) { drop(key); continue; }
        if (got.collected) next.delete(key);   // what is left is looked at on the next pass
        // said a day after the close at the earliest: a settlement may still be on its way
        const is = !got.nothing || !(now() > close + DUE_DAY_MS) ? null : got.lock || known || nothing === 'back' ? 'back' : got.asked ? 'none' : null;
        const goes = is === 'back' ? Math.max(DUE_NOTHING_MS, 2 * Number(contract.stakeExpiryBlocks) * DUE_BLOCK_MS) : DUE_NO_LOCK_MS;
        if (got.final || (is && now() > close + goes)) { drop(key); continue; }
        try { const r = JSON.parse(storage.getItem(key)); if (r && (is || r.nothing)) { delete r.nothing; storage.setItem(key, JSON.stringify({ ...r, ...(is ? { nothing: is, lookedMs: now() } : {}) })); } } catch { /* as it was */ }
      }
    },
  };
  return self;
}

export const SENT_PREFIX = 'arena.wallet.sent.';
/**
 * THE NOTES A POCKET WAS SENT, KEPT UNTIL THE LOBBY SAYS IT HAS THEM (kanban #5414): it waits 90 s for its answer, and its tab may close - notes nobody took would be lost. One key per
 * ticket: { round, intent, atMs, confirms, ecash }; written with the send's intent before the wallet sends, with the notes right after.
 */
export function frameSent({ storage, player }) {
  const mine = `${SENT_PREFIX}${String(player).slice(0, 16)}.`;
  const read = (k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } };
  return {
    get: (tid) => read(mine + tid),
    keep: (tid, row) => { try { storage.setItem(mine + tid, JSON.stringify(row)); return storage.getItem(mine + tid) !== null; } catch { return false; } },
    drop: (tid) => storage.removeItem(mine + tid),
    ids: () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k) => k && k.startsWith(mine)).map((k) => k.slice(mine.length)),
  };
}
