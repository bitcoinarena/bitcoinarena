// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHEN THE LOBBY ASKS WHICH SEAT FOR ITS ROUND LIST (kanban #6024, measured on the live page 2026-12-22: 690 MB in 41 minutes for two browsers, 565 MB of it
// GET /rounds - every open lobby read all 14 seats' whole lists again every 5 s, about 136 KB/s, while a seat signs its list once in 45 s).
//
// A seat signs its list for one time, a new one every LIST_WINDOW_MS, and a listing counts for 60 s from that time (lobby.js LOBBY_SKEW_MS). So:
// - THE WHOLE LIST of a seat is read again when its next window has begun (signed time + 46 to 51 s, spread over the seats). The list held is used until then,
//   and while the new one is on its way. What counts is not decided here: fetchLobby checks time, signature and agreement on every read, as before.
// - EVERY PROBE_EVERY_MS one seat is asked for a list of no game (0.1 KB), the one not heard for the longest first: a seat that is gone is known within half a
//   minute, and a new window sooner than by the clock.
// - EVERY WATCH_EVERY_MS the first seat, whose joined count is the one shown, is read for each series' next round. Its rows replace the same rounds' older ones.
// - SOONER, where something is about to change: an empty list, a committee time that has come. (Who is seated changes only with a seat's window, server.js.)
// - AT ONCE: a seat another request of the page failed at; every other seat when one that answered fails, for a stop often takes more than one; the next rounds of
//   every seat when the first one drops a round it listed; those of the round's seats when the player taps.
// A seat that fails loses its list at once, and with it its word on every round.
export const LIST_WINDOW_MS = 45000;
const LIST_TURNED_MS = 1000, LIST_SPREAD_MS = 5000, LIST_AGAIN_MS = 5000, LIST_OPENS_MS = 2000;
export const PROBE_EVERY_MS = 2000;
export const WATCH_EVERY_MS = 4000;
const PROBE_NOT_AGAIN_MS = 10000;                 // a seat heard this recently is not probed
const DROP_ASKS_MS = 10000;                       // the others are asked about a dropped round at most this often: one lying seat costs no more
const LISTS_ACTIVE_MS = 5000;                     // probe and watch only for a lobby that is painted, not for one read a minute
const LISTS_ROOM_MS = 35000;                      // a seat counts a round as its series' next one while it has 30 s left (server NEXT_ROOM_MS)
export const GAMES_PER_ASK = 16;                  // a seat reads at most 16 ids from `games`
const SEATS_KEPT = 128;
const WITH_SEATS = 2;                             // so many seats hand the contracts along with their first list
const NO_GAME = '0'.repeat(64);

const LISTS = new WeakMap();                      // fetcher -> { seats, groups }
const HINTS = new Set();                          // seats another request of this page just failed at
const listSeatOf = (node) => String(node).replace(/\/+$/, '');

/** A request of this page failed at `node`: it is the next one probed. */
export function lobbySeatHint(node) {
  if (HINTS.size >= 64) HINTS.delete(HINTS.values().next().value);
  HINTS.add(listSeatOf(node));
}

/** The seats of a round the player tapped (none named: every seat), asked for their next rounds at once. */
export function lobbyAskNow(nodes = null, { fetcher = fetch } = {}) {
  const st = LISTS.get(fetcher); if (!st) return;
  const only = nodes ? new Set(nodes.map(listSeatOf)) : null;
  for (const g of st.groups.values()) if (g.next && Date.now() - g.calledAt < LISTS_ACTIVE_MS) g.next(only);
}

/** The `games` parameter in parts of GAMES_PER_ASK ids: over 16 the filter was left out, and Up or Down (33 versions) read every game, 46 KB instead of 5. */
export function gameParts(games) {
  const ids = [...new Set((Array.isArray(games) ? games : []).map((g) => String(g).toLowerCase()))].sort(), out = [];
  for (let i = 0; i < ids.length; i += GAMES_PER_ASK) out.push(`&games=${ids.slice(i, i + GAMES_PER_ASK).join(',')}`);
  return out.length ? out : [''];
}

// when a seat's whole list is read again, from the list itself
function listDue(seat, spread, now) {
  const at = Math.min(...seat.parts.map((p) => p.at));
  let due = Number.isFinite(at) ? Math.min(at + LIST_WINDOW_MS + LIST_TURNED_MS + spread, seat.fullAt + LIST_WINDOW_MS + LIST_TURNED_MS + spread) : 0, open = 0;
  for (const p of seat.parts) for (const x of p.rounds) {
    const close = Number(x && x.entryCloseMs);
    if (!(close > now)) continue;
    open += 1;
    if (x.phase === 'pending') { const t = Number(x.committeeTimeMs) + LIST_OPENS_MS; due = Math.min(due, t > seat.fullAt ? t : 0); }
  }
  return Math.max(open ? due : 0, seat.fullAt + LIST_AGAIN_MS);
}

/**
 * Each node's list as fetchLobby takes it: a promise of { bodies: [{ node, at, rounds, signedOk }], gone }, { status } or { e }.
 * `asked(url)` reads one URL within its limit;
 * `seriesOf(id)` names a known round's series, or null.
 */
export function seatLists({ nodes, games, perSeries, fetcher, asked, nowMs, skewMs, seriesOf }) {
  let st = LISTS.get(fetcher); if (!st) { st = { seats: new Map(), groups: new Map() }; LISTS.set(fetcher, st); }
  const parts = gameParts(games), gameKey = parts.join(''), groupKey = `${gameKey} ${listSeatOf(nodes[0])}`;
  let group = st.groups.get(groupKey);
  if (!group) { group = { calledAt: -Infinity, probeAt: 0, watchAt: 0, dropAt: 0, next: null }; st.groups.set(groupKey, group); if (st.groups.size > 32) st.groups.delete(st.groups.keys().next().value); }
  const started = Date.now(), active = started - group.calledAt < LISTS_ACTIVE_MS;
  group.calledAt = started;
  const seatOf = (node) => {
    const k = `${listSeatOf(node)} ${gameKey}`;
    let s = st.seats.get(k);
    if (!s) { s = { base: listSeatOf(node), key: null, parts: null, small: null, gone: new Set(), turned: new Set(), fullAt: 0, heardAt: 0, full: null, asking: null, failed: null }; st.seats.set(k, s); if (st.seats.size > SEATS_KEPT) st.seats.delete(st.seats.keys().next().value); }
    return s;
  };
  const seats = nodes.map(seatOf);
  // THE CONTRACTS WITH THE LIST (kanban #5990: each was asked for by itself once the list was there, then its series' line, two round trips between a tap and its game): the first seats hand
  // both along with their first list. An older seat does not know the word and answers as ever; they are checked where they are read, as if they had been asked for (fetchLobby)
  const read = async (seat, next, queries, along = false) => {
    const got = await Promise.all(queries.map((q) => asked(`${seat.base}/rounds?next=${next}&compact=1${q}${along ? '&with=contracts' : ''}`)));
    const bad = got.find((r) => !r || !r.ok);
    if (bad !== undefined) return { status: bad ? bad.status : 0 };
    return { bodies: (await Promise.all(got.map((r) => r.json()))).map((b) => ({ node: String(b && b.node).toLowerCase(), at: Number(b && b.nowMs),
      rounds: b && Array.isArray(b.rounds) ? b.rounds : [], signedOk: new Set(), given: along && b && b.contracts && typeof b.contracts === 'object' ? { contracts: b.contracts, series: b.series } : null })) };
  };
  // a seat that answered before and fails now: the others are probed at once
  const lost = (seat, why) => {
    const had = !!seat.parts;
    Object.assign(seat, { parts: null, small: null, failed: why });
    if (had) ask(seats.filter((s) => s !== seat && Date.now() - s.heardAt > LIST_TURNED_MS), true);
    return why;
  };
  const whole = (seat) => {
    if (!seat.full) seat.full = read(seat, perSeries, parts, !seat.fullAt && seats.indexOf(seat) < WITH_SEATS).then((got) => {
      if (!got.bodies) return lost(seat, got);
      // ONE SEAT, ONE KEY: a part that names another key is not this seat's word
      seat.key = got.bodies[0].node;
      const now = Date.now(), n = Math.max(1, seats.length - 1);
      Object.assign(seat, { parts: got.bodies.filter((b) => b.node === seat.key), small: null, gone: new Set(), turned: new Set(), fullAt: now, heardAt: now, failed: null });
      seat.due = listDue(seat, Math.round(LIST_SPREAD_MS * Math.max(0, seats.indexOf(seat)) / n), now);
      return null;
    }).catch((e) => lost(seat, { e })).finally(() => { seat.full = null; });
    return seat.full;
  };
  // THE ROUNDS A SEAT NO LONGER LISTS (a round closed or void before its entry close): its series' next round of the whole list is missing from the small one,
  // which names a later round of that series, or none still open. That seat's word on it is gone at once, and the others are asked for theirs
  const drops = (seat, now) => {
    let news = false;
    const next = new Map(), said = new Map(), ids = new Set();
    for (const p of seat.parts) for (const x of p.rounds) {
      const id = String(x && x.id).toLowerCase(), close = Number(x && x.entryCloseMs), series = close > now + LISTS_ROOM_MS ? seriesOf(id) : null;
      if (series && !(next.has(series) && next.get(series).close <= close)) next.set(series, { id, close });
    }
    for (const x of seat.small.rounds) {
      const id = String(x && x.id).toLowerCase(), close = Number(x && x.entryCloseMs), series = seriesOf(id);
      ids.add(id); if (series && close > now) said.set(series, Math.max(said.get(series) || 0, close));
    }
    for (const id of ids) seat.gone.delete(id);
    // a round this seat plays no more, or plays now (the backup rule: a backup until its primary has its certificate): the others are asked for theirs
    const was = new Map(seat.parts.flatMap((p) => p.rounds).map((x) => [String(x && x.id).toLowerCase(), x && x.played]));
    for (const x of seat.small.rounds) { const p = was.get(String(x && x.id).toLowerCase()); if (typeof p === 'boolean' && typeof x.played === 'boolean' && p !== x.played && !seat.turned.has(x.id)) { seat.turned.add(x.id); news = true; } }
    for (const [series, x] of next) {
      if (ids.has(x.id) || seat.gone.has(x.id) || (said.has(series) && said.get(series) <= x.close)) continue;
      seat.gone.add(x.id); news = true;
    }
    if (news && now - group.dropAt >= DROP_ASKS_MS) { group.dropAt = now; ask(seats.filter((s) => s !== seat)); }
  };
  // one seat's next rounds, or with `probe` a list of no game: is it there, and has its next window begun
  function ask(which, probe = false) {
    for (const seat of which) {
      if (!seat.parts || seat.asking || seat.full) continue;
      HINTS.delete(seat.base);
      const had = seat.parts, live = [...new Set(had.flatMap((p) => p.rounds.map((x) => x && x.game && x.game.id)).filter(Boolean))];
      seat.asking = read(seat, 1, [probe ? `&games=${NO_GAME}` : gameKey ? gameParts(live.length ? live : games)[0] : '']).then((got) => {
        if (seat.parts !== had) return;           // its whole list came meanwhile
        if (!got.bodies) { lost(seat, got); return; }
        const b = got.bodies[0], now = Date.now();
        if (b.node !== seat.key) return;
        seat.heardAt = now;
        if (b.at > Math.min(...had.map((p) => p.at))) seat.due = Math.min(seat.due, Math.max(now, seat.fullAt + LIST_AGAIN_MS));   // its next window: the whole list is due
        if (!probe) { seat.small = b; drops(seat, now); }
      }).catch((e) => { if (seat.parts === had) lost(seat, { e }); }).finally(() => { seat.asking = null; });
    }
  }
  group.next = (only) => ask(seats.filter((s) => !only || only.has(s.base)));

  const told = (seat) => ({ bodies: seat.small ? [seat.small, ...seat.parts] : seat.parts, gone: seat.gone });
  const answers = seats.map(async (seat) => {
    if (seat.failed) { const f = seat.failed; seat.failed = null; return f; }   // it failed behind the page: said once, as a read that failed now
    if (seat.parts && started < seat.due) return told(seat);
    const reading = whole(seat);
    if (seat.parts && seat.parts.every((p) => Math.abs(nowMs - p.at) < skewMs - 1000)) return told(seat);   // still good: the new one comes behind it
    const failed = await reading;
    if (failed) { seat.failed = null; return failed; }
    return seat.parts ? told(seat) : { e: new Error('its list was dropped') };
  });
  if (active) {
    if (started - group.watchAt >= WATCH_EVERY_MS) { const w = seats.find((s) => s.parts); if (w) { group.watchAt = started; ask([w]); } }
    if (started - group.probeAt >= PROBE_EVERY_MS) {
      const idle = seats.filter((s) => s.parts && !s.asking && !s.full);
      const s = idle.find((x) => HINTS.has(x.base)) || idle.filter((x) => started - x.heardAt >= PROBE_NOT_AGAIN_MS).sort((a, b) => a.heardAt - b.heardAt)[0];
      if (s) { group.probeAt = started; ask([s], true); }
    }
  }
  return answers;
}

/** How long a hidden lobby still reads: a payment in another app, a wait of the player's tap (kanban #5369: 180 s with its own word, `busy`). */
export const HIDDEN_READS_MS = 120000;
/** Is the lobby read now? Seen: yes. Hidden: while something of the player's runs, and HIDDEN_READS_MS after it was last seen. */
export function lobbyReadsNow({ hidden, hiddenAt = 0, busy = false, now = Date.now() }) {
  return !hidden || !!busy || now - Number(hiddenAt || 0) < HIDDEN_READS_MS;
}
