// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAME RELAY'S STANDING (kanban #2847, ruling #4435 (c), ruling #4436): the identities tools/nostr-relay.mjs lets post without proof of work
// and never evicts. An identity has standing only when a round it staked and settled in has a season account signed by the threshold of that
// round's own committee (mergeSignedSeasonAccounts, as nostr-badges reads it). The listed seats (ARENA_RELAY_STANDING_SEATS) are only where the
// accounts are read; what they serve unsigned gives no standing (#4294: one modified listed seat named 400 invented keys).
import { mergeSignedSeasonAccounts, seasonRoundsFromJson } from '../../arena-protocol/src/season.js';
import { schnorr } from './schnorr.js';

/** Ruling #4435 (b), kept by #4436 4: identities only one listed seat serves add at most this many per seat, counted over standing accounts. */
export const STANDING_ALONE_MOST = 64;
// EACH PAGE READ UP TO A BOUND (kanban #4265): past 4 MB a page or 48 MB a seat the read stops and the seat is taken as not answered for the rest
const PAGE_MOST = 4 * 1048576, SEAT_MOST = 48 * 1048576;
// ONE SEAT'S TIME BOUNDED, SEATS IN PARALLEL (kanban #4721): one deadline for all of a seat's games and pages; past it what it served counts
const SEAT_MS = 240000;
// UNTIL THE RELAY DERIVES EACH ROUND'S COMMITTEE ITSELF (ruling #4436 3): no draw, so no account stands and every key is at the base limits
const NO_DRAW = () => ({ ok: false, why: 'this relay derives no round committee: standing from season accounts is off (ruling #4436 3)' });
const verify = (sig, msg, key) => { try { return schnorr.verify(sig, msg, key); } catch { return false; } };

async function jsonUpTo(r, most) {
  if ((!r.body || typeof r.body.getReader !== 'function') && typeof r.text !== 'function') return { j: await r.json(), n: 0 };   // a fetcher handing parsed JSON only
  if (!r.body || typeof r.body.getReader !== 'function') { const t = await r.text(); if (t.length > most) throw new Error('too big'); return { j: JSON.parse(t), n: t.length }; }
  const reader = r.body.getReader(), parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break; n += value.byteLength;
    if (n > most) { try { await reader.cancel(); } catch { /* gone */ } throw new Error('too big'); }
    parts.push(value);
  }
  const all = new Uint8Array(n); let o = 0; for (const x of parts) { all.set(x, o); o += x.byteLength; }
  return { j: JSON.parse(new TextDecoder().decode(all)), n };
}

/** One listed seat's GET /season-rounds over `games` and 90 days, page by page, as served (JSON rounds). */
async function seasonRoundsOf(base, games, fetcher) {
  const until = Date.now() + SEAT_MS, rounds = [];
  for (const game of games) {
    try {
      let after = '', seatLeft = SEAT_MOST;
      for (let page = 0; page < 200; page++) {
        const left = until - Date.now();
        if (left <= 0) return rounds;
        const r = await fetcher(`${base}/season-rounds?game=${encodeURIComponent(game)}&days=90&page=1${after ? `&after=${after}` : ''}`, { signal: AbortSignal.timeout(Math.min(30000, left)) });
        const { j, n } = await jsonUpTo(r, Math.min(PAGE_MOST, seatLeft));
        seatLeft -= n;
        if (Array.isArray(j.rounds)) rounds.push(...j.rounds);
        if (!j.next) break;
        after = j.next;
      }
    } catch { /* the next game */ }
  }
  return rounds;
}

// A PAID, SETTLED, PLAYED ENTRY ONLY (kanban #3034): staked, its amount settled, not a bot, under a round key that is not its identity
const playersOf = (round) => (round.void ? [] : round.entries.filter((e) => typeof e.stakeMsat === 'bigint' && e.stakeMsat > 0n && e.payoutMsat !== null
  && e.bot !== true && e.roundKey && e.roundKey !== e.player && !/VOID|NO_QUORUM/i.test(String(e.outcome || ''))).map((e) => e.player));

/** The identities with standing: the players of every account the listed seats serve that its round's committee threshold signed. */
export async function readStanding(seats, games, fetcher = fetch) {
  const lists = new Map(await Promise.all(seats.map(async (base) => [base, seasonRoundsFromJson(await seasonRoundsOf(base, games, fetcher))])));
  const merged = mergeSignedSeasonAccounts(lists, { seatsOf: NO_DRAW, verify });
  const stood = new Map(merged.rounds.map((r) => [r.roundId, r]));
  const got = new Set();
  const named = new Map(), alone = new Map();   // round|player -> listed seats serving its standing account; seat -> the players it served, in its order
  for (const [base, list] of lists) {
    for (const raw of list) {
      const round = stood.get(String((raw && raw.roundId) || '').toLowerCase());
      if (!round) continue;
      for (const p of playersOf(round)) {
        const at = `${round.roundId}|${p}`, by = named.get(at) || named.set(at, new Set()).get(at);
        by.add(base); if (by.size >= 2) got.add(p);
        (alone.get(base) || alone.set(base, []).get(base)).push(p);
      }
    }
  }
  for (const list of alone.values()) {
    let n = 0;
    for (const p of new Set(list)) { if (got.has(p)) continue; if (n >= STANDING_ALONE_MOST) break; got.add(p); n++; }
  }
  return got;
}
