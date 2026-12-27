// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHERE A PLAYER WAITS ALONE (kanban #6905): the next one who taps sits down there. Known from the seats' own signed lists, the count of players joined, which every page reads anyway;
// no server of ours is asked and nothing is sent. A count says how many sit at a table, never who.
import { lobbyListingSigned } from './lobby.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';

/** A count is used no longer than this. */
export const TABLE_COUNTS_KEEP_MS = 30000;
/**
 * How long after the last read the counts are read again, by how long the player did nothing (kanban #6905, #6024: no megabytes): TABLE_PAUSE_MS for two minutes, 30 s until five, then not at
 * all until he moves. A read is some 24 KB, so a lobby left open takes 12 of them, 0.3 MB, and nothing more.
 */
const TABLE_PAUSE_MS = 20e3;
export const tableCountsGap = (quietMs) => (quietMs < 120e3 ? TABLE_PAUSE_MS : quietMs < 300e3 ? 30e3 : Infinity);
/**
 * Of the listed `rows`, those the next tap could take: with `meetMs` left, and closing no later than the first a tap takes by itself (`tapMs` left, and the pause until the next read more).
 * Not the tables after that: 2 to 6 of some 10 on the live grids.
 */
export function nextTables(rows, { nowMs = Date.now(), meetMs = 90000, tapMs = 120000, pauseMs = TABLE_PAUSE_MS } = {}) {
  const left = (r) => Number(r.entryCloseMs) - nowMs, open = (rows || []).filter((r) => left(r) >= meetMs), first = Math.min(...open.map(left).filter((x) => x >= tapMs + pauseMs));
  return open.filter((r) => left(r) <= first);
}
const least = (seats, needed) => seats - needed + 1;   // more seats than may lie

/**
 * How many sit there, from what each of the round's seats says (`joined`, one number a seat): 1 once more seats than may lie say somebody does and none says two;
 * 2 once that many say two; else 0 - nobody, or not known. So two lying seats fill no table and seat nobody.
 */
export function tableSits(joined, seats = 7, needed = 5) {
  const n = (joined || []).map(Number), two = n.filter((x) => x >= 2).length, one = n.filter((x) => x >= 1).length, k = least(seats, needed);
  return two >= k ? 2 : one >= k && !two ? 1 : 0;
}
const seatsOfRow = (r) => { const keys = new Set((r.contract.nodes || []).map((k) => toHex(k))), by = new Map(); for (const c of r.said || []) if (keys.has(c.key) && !by.has(c.key)) by.set(c.key, String(c.node).replace(/\/+$/, '')); return by; };
const neededOf = (r) => { try { return receiptsNeeded(r.contract.gameVerifySlots); } catch { return 0; } };   // a threshold not known: no count is believed
/** A row's count as its own list says it (fetchLobby's `said`, only the listings that count). */
export const rowSits = (r) => tableSits((r.said || []).filter((c) => c && c.counts).map((c) => c.joined), (r.contract.nodes || []).length, neededOf(r));

/** The fewest seats that cover each of `rows` once more than needed for a word: 4 to 6 of 14 for the live tables. `all`: every seat of theirs. */
export function tableSeats(rows, { all = false } = {}) {
  const of = (rows || []).map((r) => ({ urls: new Set(seatsOfRow(r).values()), want: least((r.contract.nodes || []).length, neededOf(r)) + 1 })), out = new Set();
  if (all) return [...new Set(of.flatMap((x) => [...x.urls]))];
  for (;;) {
    const gain = new Map();
    for (const x of of) if ([...x.urls].filter((u) => out.has(u)).length < x.want) for (const u of x.urls) if (!out.has(u)) gain.set(u, (gain.get(u) || 0) + 1);
    if (!gain.size) return [...out];
    out.add([...gain].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0]);
  }
}

/** round id -> 0, 1 or 2, read now, for those of `rows` that enough seats spoke of (`next=3`: with two of a series, one closing in 160 s was not in the seats' answer). Only fresh, signed words of the round's own seats count, one a seat. Never throws. */
export async function readTableSits(rows, { fetcher = fetch, verify, now = () => Date.now(), skewMs = 60000, ms = 4000, all = false } = {}) {
  const by = new Map((rows || []).map((r) => [r.id, { r, joined: new Map() }])), games = [...new Set((rows || []).map((r) => toHex(r.contract.gameId)))].slice(0, 16);
  if (!by.size || typeof verify !== 'function') return new Map();
  await Promise.all(tableSeats(rows, { all }).map(async (u) => {
    try {
      const r = await fetcher(`${u}/rounds?next=3&compact=1&games=${games.join(',')}`, { signal: AbortSignal.timeout(ms) }); if (!r.ok) return;
      const b = await r.json(), key = String(b.node).toLowerCase(), at = Number(b.nowMs);
      if (!(Math.abs(at - now()) <= skewMs)) return;
      for (const x of Array.isArray(b.rounds) ? b.rounds : []) {
        const t = x && by.get(String(x.id).toLowerCase());
        if (t && !t.joined.has(key) && seatsOfRow(t.r).has(key) && lobbyListingSigned(verify, { id: t.r.id, nodeKey: key, nowMs: at, x })) t.joined.set(key, Number(x.joined) || 0);
      }
    } catch { /* that seat says nothing now */ }
  }));
  return new Map([...by].filter(([, t]) => t.joined.size >= least((t.r.contract.nodes || []).length, neededOf(t.r))).map(([id, t]) => [id, tableSits([...t.joined.values()], (t.r.contract.nodes || []).length, neededOf(t.r))]));
}
