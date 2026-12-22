// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE HEALTH WATCHER'S "A ROUND ENDED SHORT OF ATTESTOR WORDS" CHECK (kanban #6095). A seat that took part in a drawn round lists it in
 * GET /duty attestShortfalls once it is VOID with fewer words than it needs, so every answering seat is asked. One alert per round,
 * with the drawn seats that owed a word; never repeated and never "resolved" (the round leaving a list of 20 changes nothing).
 */
const HEX32 = /^[0-9a-f]{64}$/;
// a round that ended longer ago than this is not news, and may be forgotten without being said again. Above the longest market deadline
// (7 days, manifest.js), because a round is listed only once its deadline passed
export const SHORTFALL_NEWS_MS = 8 * 24 * 3600000;

/** Every answering seat's attestShortfalls: the duty seats' bodies already read, the others asked four at a time. */
export async function gatherShortfalls(io, cfg, f) {
  const bodies = [...f.duty];
  const rest = f.seats.filter((s) => s.ok && !cfg.dutySeats.includes(s.base));
  for (let i = 0; i < rest.length; i += 4) {
    await Promise.all(rest.slice(i, i + 4).map(async (s) => { const a = await io.get(s.base, '/duty', 15000); if (a.ok) bodies.push(a.body); }));
  }
  return bodies.flatMap((b) => (b && Array.isArray(b.attestShortfalls) ? b.attestShortfalls.slice(0, 20) : []));
}

// another seat's answer, taken into the one shape used here (the game's name is its developer's text, and goes into a chat message)
function entryOf(e) {
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= 16;
  if (!e || !HEX32.test(e.round) || !count(e.held) || !count(e.needed) || !Number.isFinite(e.endedAtMs) || !Array.isArray(e.owed)) return null;
  return { round: e.round, game: String(e.game).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40), held: e.held, needed: e.needed, endedAtMs: e.endedAtMs,
    owed: e.owed.filter((k) => HEX32.test(k)).slice(0, 16) };
}

export function shortfallProblems(f, st, { problems, nowMs, seatName, appName }) {
  st.told = st.told || {};
  for (const [key, endedAtMs] of Object.entries(st.told)) if (nowMs - endedAtMs > SHORTFALL_NEWS_MS) delete st.told[key];
  const rounds = new Map();
  for (const e of (f.shortfalls || []).map(entryOf)) {
    if (!e || nowMs - e.endedAtMs > SHORTFALL_NEWS_MS) continue;
    const was = rounds.get(e.round);
    // two seats' lists: a word one of them got was not owed
    rounds.set(e.round, was ? { ...was, held: Math.max(was.held, e.held), owed: was.owed.filter((k) => e.owed.includes(k)) } : e);
  }
  const nameOf = (key) => { const s = f.seats.find((x) => x.key === key); return s ? seatName(s.base) : `node ${key.slice(0, 8)}`; };
  for (const e of rounds.values()) {
    const key = `shortfall:${e.round}`;
    if (st.told[key]) continue;
    problems.push({ key, once: e.endedAtMs, ticket: '6095', title: `round ${e.round.slice(0, 8)} (${appName(e.game)}) VOID: ${e.held} of ${e.needed} attestor words`,
      lines: [`no word from: ${e.owed.map(nameOf).join(', ')}`], tried: ['nothing (read-only)'], needs: 'the [attest] lines of those seats read, see #6095', alert: true });
  }
}
