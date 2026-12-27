// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WAS A ROUND'S GAME PAGE EVER ASKED FOR? (kanban #7013: paid entries sent nothing, and nobody could say whether the game had opened.) The hosting seat says the
// first GET /play/<round> of a round, and each seat that closes a round with entries says one line: how many, how many sent something, and whether the page was
// asked here. The round and its times only: no player, no address. What is kept is bounded, and nothing here may hold a request up or fail it.

/** How long after the close its line is written: moves are revealed and last marks arrive after it. */
export const PLAY_LINE_AFTER_MS = 120_000;
/** How many rounds are remembered at once. */
export const PLAY_ROUNDS_MOST = 4096;
/** Past this many entries the ones that sent something are not counted (a day's round). */
export const PLAY_COUNT_MOST = 512;
/** A round that ended longer ago than this says nothing: a close run again after a restart is not news, and its rows may be gone. */
export const PLAY_STALE_MS = 2 * 3600_000;
/** A page is open a while before its entry is made (the choice is in the game): "not asked" needs this process to have run that long before the first entry. */
export const PLAY_KNOWN_MARGIN_MS = 30 * 60_000;

/**
 * Is this request a player's browser loading the page? Every committee seat fetches /play of the others while entry is open (the hosting look, the pocket probe),
 * so only a browser's own load counts: its Sec-Fetch-Dest says a page or a frame; a browser that sends none names itself as one.
 */
export function playersLoad(headers = {}) {
  const dest = headers['sec-fetch-dest'];
  return dest ? dest === 'document' || dest === 'iframe' || dest === 'frame' : /^Mozilla\//.test(String(headers['user-agent'] || ''));
}

/**
 * What the seat's store says of a closed round: null with no entry to speak of. In a round with stake only the entries whose stake this seat saw are counted (an
 * entry is taken before its lock is verified). `sent` counts those with a mark (taken, offered, refused or too late), a signed input batch or a revealed move; an
 * entry that carries a pick (`pickOf` on one entry's bytes) sends nothing more, so there each has sent. null: too many to count.
 */
export function playOfRound(db, rid, { paid, endMs = null, pickOf = () => false }) {
  const mine = `FROM entries e WHERE e.round_id = ? AND e.entry_id NOT IN (SELECT entry_id FROM market_cancels)${paid
    ? ' AND (EXISTS (SELECT 1 FROM stake_seen s WHERE s.entry_id = e.entry_id) OR EXISTS (SELECT 1 FROM stake_locks k WHERE k.entry_id = e.entry_id))' : ''}`;
  const got = db.prepare(`SELECT COUNT(*) AS n, MIN(e.joined_ms) AS first ${mine}`).get(rid);
  const entries = Number(got.n);
  if (!entries) return null;
  // ONE ENTRY IS READ for the kind of the round, never all of them (a day's round holds thousands)
  let pick = false; try { pick = !!pickOf(db.prepare(`SELECT e.contract AS contract ${mine} LIMIT 1`).get(rid).contract); } catch { pick = false; }
  let sent = entries;
  if (!pick) {
    sent = entries > PLAY_COUNT_MOST ? null : Number(db.prepare(`SELECT COUNT(*) AS n ${mine} AND (
         EXISTS (SELECT 1 FROM checkpoints c WHERE c.round_id = e.round_id AND c.entry_id = e.entry_id)
      OR EXISTS (SELECT 1 FROM batches b WHERE b.round_id = e.round_id AND b.entry_id = e.entry_id)
      OR EXISTS (SELECT 1 FROM offered_marks o WHERE o.round_id = e.round_id AND o.entry_id = e.entry_id)
      OR EXISTS (SELECT 1 FROM head_to_head_reveals h WHERE h.round_id = e.round_id AND h.entry_id = e.entry_id)
      OR EXISTS (SELECT 1 FROM refused_first_marks r WHERE r.entry_id = e.entry_id)
      OR EXISTS (SELECT 1 FROM start_forfeits f WHERE f.entry_id = e.entry_id))`).get(rid).n);
  }
  return { paid: !!paid, entries, sent, firstJoinedMs: Number(got.first), endMs };
}

export function playSeen({ log = console.log, now = () => Date.now(), most = PLAY_ROUNDS_MOST, afterMs = PLAY_LINE_AFTER_MS,
  later = (f, ms) => { const t = setTimeout(f, ms); if (t.unref) t.unref(); } } = {}) {
  const asked = new Set(), closed = new Set();
  // "not asked" is said only of a round this process could have seen being asked: it ran well before the first entry, since its start and its last forgetting
  let knownFrom = now();
  const bound = (set, lost) => { while (set.size > most) { set.delete(set.values().next().value); if (lost) knownFrom = now(); } };
  const say = (line) => { try { log(line); } catch { /* a line, never a failure */ } };
  return {
    asked(rid, startMs) {
      try {
        if (asked.has(rid) || closed.has(rid)) return;
        asked.add(rid);
        bound(asked, true);
        const at = now(), left = Math.round((Number(startMs) - at) / 1000);
        say(`[play] ${rid.slice(0, 16)} page asked at ${new Date(at).toISOString()}, ${Number.isFinite(left) ? left : '?'} s to the start`);
      } catch { /* never a failed request */ }
    },
    closed(rid, read) {
      try {
        if (closed.has(rid)) return;
        closed.add(rid);
        bound(closed, false);
        const closedAt = now();
        later(() => {
          try {
            const r = read();
            // the close's time is the round's own end where that is past: a close run again long after says nothing
            const at = r && Number(r.endMs) > 0 ? Math.min(closedAt, Number(r.endMs)) : closedAt;
            if (r && closedAt - at <= PLAY_STALE_MS) {
              const page = asked.has(rid) ? 'asked' : r.firstJoinedMs - PLAY_KNOWN_MARGIN_MS > knownFrom ? 'not asked' : 'unknown';
              say(`[play] ${rid.slice(0, 16)} closed at ${new Date(at).toISOString()}: ${r.paid ? 'paid' : 'free'}, ${r.entries} entries, ${r.sent === null ? '?' : r.sent} sent, page ${page}`);
            }
          } catch (e) { say(`[play] ${rid.slice(0, 16)} closed: not read (${String(e && e.message || e).slice(0, 120)})`); } finally { asked.delete(rid); }
        }, afterMs);
      } catch { /* never a failed close */ }
    },
  };
}
