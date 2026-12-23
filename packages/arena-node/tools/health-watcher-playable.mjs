// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE HEALTH WATCHER'S "TOMORROW IS PLAYABLE" CHECK (kanban #5114, prevention after 2026-12-14: Orange Pill Run v2/v3 days were posted at
 * protocol 41 for a client that reads to 40, and seen only when the owner played). From committee time on, the seats' GET /duty lists every
 * series held for today and tomorrow put to the game's pinned client (days[].clientCheck, kanban #5111 - the seats' own client-reads.js check
 * of #5110), the grids a duty held back (notPosted) and the rounds a seat refused (clientRefusals). Per game and day:
 *   - a held series its client cannot read: alerted at once, with the fix path (a late day or an emergency grid at the client's version)
 *   - its first round not seated by any seat from 30 min before its start: alerted after HW confirm passes
 *   - a grid a duty did not post, a round a seat refused for its client: alerted
 * and one status line per game in every pass ("Orange Pill Run 12-15: 1 series, protocol 40 readable (client 2f8e016e to 40), first 00:00Z,
 * seated yes"). Pure: facts in, lines and problems out.
 * A client a seat refuses (`refused`, past a limit, kanban #6147) is helped by no other version and no emergency grid: every alert about it says so
 */

export const SEATED_BEFORE_MS = 30 * 60000;   // the first round of a day is seated 30 min before it starts
const SEATED_GRACE_MS = 10 * 60000;            // and looked at until 10 min after (after that the next-hour check, a., has it)
const NAMES = { 'rock-paper-scissors': 'RPS', nextblock: 'Next Block', 'btc-updown-15m': 'Up/Down', 'orange-pill-run': 'Orange Pill Run' };
const nameOf = (g) => NAMES[g] || g || '?';
const hm = (ms) => new Date(Number(ms)).toISOString().slice(11, 16);
const md = (day) => String(day || '').slice(5);
// kanban #5114 (2026-12-19): a /duty day entry's `covers` can be one day after the series it holds (the 00:00Z primary of 12-19 under
// covers 12-20), so a game and day are labelled by the UTC day their first round starts, not by `covers`
const dayOf = (ms) => new Date(Number(ms)).toISOString().slice(0, 10);
const isSeated = (c) => !!(c && c.seated && c.seated.game && c.seated.settlement);

/** The /duty body that holds the most client checks (a seat not yet on #5111 serves none), or the first. */
const bestOf = (bodies) => (bodies || []).filter(Boolean).slice().sort((a, b) => checks(b) - checks(a))[0] || null;
const checks = (d) => (d.days || []).reduce((n, x) => n + ((x && x.clientCheck) || []).length, 0);

/** Per day and game: { covers, period, game, series: [..], unreadable: [..], firstStartMs, protocols, clients }. */
export function playableOf(dutyBodies) {
  const d = bestOf(dutyBodies);
  const out = [];
  if (!d) return { served: false, games: out };
  let served = false;
  for (const day of d.days || []) {
    if (!Array.isArray(day.clientCheck)) continue;
    served = true;
    const by = new Map();
    for (const x of day.clientCheck) { const g = x.game || '?'; if (!by.has(g)) by.set(g, []); by.get(g).push(x); }
    for (const [game, xs] of by) {
      const unreadable = xs.filter((x) => x.ok === false);
      out.push({ covers: day.covers, period: day.period, game, series: xs, unreadable,
        firstStartMs: Math.min(...xs.map((x) => Number(x.startMs))), protocols: [...new Set(xs.map((x) => x.protocol))].sort((a, b) => a - b),
        clients: [...new Set(xs.map((x) => `${String(x.client || '?').slice(0, 8)}${Number.isInteger(x.most) ? ` to ${x.most}` : x.unknown ? ' (range unknown)' : ''}`))] });
    }
  }
  return { served, games: out };
}

/** Is the round of `game` starting at `startMs` seated by any seat's listing (the watcher's GET /rounds?next=8 bodies)? null: no seat lists it. */
export function seatedAt(lists, game, startMs) {
  let listed = false;
  for (const body of lists || []) {
    const names = new Map(((body && body.games) || []).map((g) => [String(g.id).toLowerCase().slice(0, 16), g.name]));
    for (const r of (body && body.rounds) || []) {
      if (!r || Number(r.startTimeMs) !== Number(startMs)) continue;
      const n = names.get(String(r.game && r.game.id).toLowerCase().slice(0, 16)) || (r.game && r.game.name);
      if (n !== game) continue;
      listed = true;
      if (isSeated(r.committee)) return true;
    }
  }
  return listed ? false : null;
}

/** One line per game and day for the pass's log. */
export function playableLines(f) {
  const t = f.playtest && f.playtest.kind === 'playtest-5112' ? f.playtest : null;
  const pt = t ? [`play test ${new Date(Number(t.atMs)).toISOString().slice(5, 16)}Z (${t.trigger}): ${t.ok ? `PASS ${(t.steps || []).length} steps` : `FAIL ${(t.failed || []).map((x) => x.name).join(', ')}`}`] : [];
  return [...gameLines(f), ...pt];
}
function gameLines(f) {
  const p = playableOf(f.duty);
  if (!p.served) return f.duty && f.duty.length ? ['client check: not served by the duty seats yet (kanban #5111 not rolled)'] : [];
  return p.games.map((g) => {
    const read = g.unreadable.length
      ? `UNREADABLE ${g.unreadable.length} of ${g.series.length} series (protocol ${[...new Set(g.unreadable.map((x) => x.protocol))].join('/')}, client ${g.clients.join(', ')})`
      : `${g.series.length} series, protocol ${g.protocols.join('/')} readable (client ${g.clients.join(', ')})`;
    const due = f.nowMs >= g.firstStartMs - SEATED_BEFORE_MS;
    const s = due ? seatedAt(f.lists, g.game, g.firstStartMs) : undefined;
    // kanban #5114: a round no seat lists any more after its start has started (the listing drops it), it is not "not listed"
    const seat = !due ? `seated: due ${hm(g.firstStartMs - SEATED_BEFORE_MS)}Z` : s === true ? 'seated yes' : s === false ? 'NOT SEATED' : f.nowMs < g.firstStartMs ? 'NOT LISTED' : 'started';
    return `${nameOf(g.game)} ${md(dayOf(g.firstStartMs))}: ${read}, first ${hm(g.firstStartMs)}Z, ${seat}`;
  });
}

// kanban #6147: a client past a list limit is read at no protocol version, so no replacement at a version helps
const REFUSED_FIX = 'a game version whose pinned client is within the list limits (the line above names the limit); no other protocol version helps';

/** An alert's lines and advice, `whys` naming for each thing it covers why its client is refused (null: it is not). */
export const withRefusals = (whys, { lines, needs }) => ({ lines: [...lines, ...new Set(whys.filter(Boolean))], needs: whys.every(Boolean) ? REFUSED_FIX : needs });

/**
 * Why the seats refuse app `name`'s client, or null: for an alert that finds nothing of the app to play and has no reason of its own. The
 * first of these that says anything of the app decides, and all it says must be refused: the series held for `period`; the grids not posted
 * (under the duty's own name of the app, /duty apps[].app); the rounds refused (all kept: a seat keeps a round once, at its first refusal).
 */
export function refusedWhy(dutyBodies, name, period) {
  const bodies = (dutyBodies || []).filter(Boolean), days = bodies.flatMap((d) => d.days || []);
  const keys = new Set([name, ...days.flatMap((x) => x.apps || []).filter((a) => a.name === name).map((a) => a.app)]);
  const said = [
    days.filter((x) => x.period === period).flatMap((x) => x.clientCheck || []).filter((x) => x.game === name),
    bodies.flatMap((d) => d.notPosted || []).filter((x) => keys.has(x.game)),
    bodies.flatMap((d) => d.clientRefusals || []).filter((x) => gameOfRefusal(x) === name),
  ].find((xs) => xs.length);
  return said && said.every((x) => x.refused) ? said[0].why : null;
}
const gameOfRefusal = (x) => String(x.game || '?').replace(/@\d+$/, '');

/**
 * The problems of this check, pushed into `problems`; `streak(key, on)` the watcher's pass counter, `confirm` its passes before an alert.
 */
export function playableProblems(f, { problems, streak, confirm = 2, nowMs = f.nowMs }) {
  const p = playableOf(f.duty);
  const fix = (g, covers) => `a replacement at the client's version: a late day (ARENA_DUTY_LATE_DAY=${g}:${covers} on the duty seat, kanban #4911/#4912) or an emergency grid (runbook #757)`;
  for (const g of p.games) {
    // kanban #5120: labelled by the UTC day the unreadable series starts (a /duty day entry can carry the previous day's primary), and a day
    // that already has a readable series of the same game starting at or after it (a late day, #4911) is not alerted again
    const dayKey = (ms) => new Date(Number(ms)).toISOString().slice(0, 10);
    const replaced = (x) => p.games.some((o) => o.game === g.game && o.series.some((y) => y.ok !== false && dayKey(y.startMs) === dayKey(x.startMs) && Number(y.startMs) >= Number(x.startMs)));
    const byDay = new Map();
    for (const x of g.unreadable) { if (replaced(x)) continue; const k = dayKey(x.startMs); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(x); }
    for (const [day, xs] of byDay) {
      const key = `unreadable:${day}:${g.game}`;
      streak(key, true);
      problems.push({ key, ticket: '5114', title: `${nameOf(g.game)} ${md(day)}: posted round(s) its client cannot read`,
        lines: xs.slice(0, 3).map((x) => `series ${String(x.series).slice(0, 8)} at ${hm(x.startMs)}Z: ${x.why || `protocol ${x.protocol}`}`),
        tried: ['nothing (read-only)'], needs: xs.every((x) => x.refused) ? REFUSED_FIX : fix(g.game, day), alert: true });
    }
    // seated 30 min before the day's first round, until 10 min after it
    if (nowMs >= g.firstStartMs - SEATED_BEFORE_MS && nowMs < g.firstStartMs + SEATED_GRACE_MS) {
      const s = seatedAt(f.lists, g.game, g.firstStartMs);
      const key = `unseated:${g.covers}:${g.game}`;
      // kanban #5114: not listed any more once it started = started (the listing drops it), not a problem
      if (s === true || !(f.lists || []).some(Boolean) || (s === null && nowMs >= g.firstStartMs)) { streak(key, false); continue; }
      const n = streak(key, true), day = dayOf(g.firstStartMs);
      const first = g.series.filter((x) => Number(x.startMs) === g.firstStartMs);
      problems.push({ key, ticket: '5114', title: `${nameOf(g.game)} ${md(day)}: first round ${hm(g.firstStartMs)}Z ${s === false ? 'not seated' : 'not listed'} ${Math.round((g.firstStartMs - nowMs) / 60000)} min before start`,
        ...withRefusals(first.map((x) => (x.refused ? x.why : null)), { lines: [`${g.series.length} series held, protocol ${g.protocols.join('/')}`], needs: fix(g.game, day) }),
        tried: ['nothing (read-only)'], alert: n >= confirm });
    }
  }
  // the grids a duty held back and the rounds a seat refused for their client (kanban #5110, #5111)
  for (const d of (f.duty || []).filter(Boolean)) {
    for (const x of d.notPosted || []) {
      const key = `not-posted:${x.game}`;
      streak(key, true);
      problems.push({ key, ticket: '5114', title: `${nameOf(x.game)}: a grid was NOT POSTED - ${x.why}`, lines: [`at ${hm(x.atMs)}Z by ${String(d.node || '?').slice(0, 8)}`],
        tried: ['nothing (the duty held it back)'], needs: x.refused ? REFUSED_FIX : fix(x.game, new Date(nowMs).toISOString().slice(0, 10)), alert: true });
    }
    const recent = (d.clientRefusals || []).filter((x) => nowMs - Number(x.atMs) <= 3600000);
    for (const [game, xs] of groupBy(recent, gameOfRefusal)) {
      const key = `client-refused:${game}`;
      streak(key, true);
      problems.push({ key, ticket: '5110', title: `${nameOf(game)}: ${xs.length} round(s) refused, the pinned client cannot read them`,
        lines: xs.slice(0, 3).map((x) => `round ${String(x.round).slice(0, 8)}: ${x.why}`), tried: ['nothing (the seats refuse them)'],
        needs: xs.every((x) => x.refused) ? REFUSED_FIX : fix(game, new Date(nowMs).toISOString().slice(0, 10)), alert: true });
    }
  }
  // the daily play test (kanban #5112): its last run's failures, once per run; no run for 26 h
  if (f.playtest && f.playtest.kind === 'playtest-5112') {
    const t = f.playtest, at = Number(t.atMs);
    if (!t.ok) {
      const key = `playtest:${t.atMs}`;
      streak(key, true);
      problems.push({ key, ticket: '5112', title: `daily play test FAILED (${t.trigger}, ${hm(at)}Z): ${(t.failed || []).map((x) => x.name).join(', ')}`,
        lines: (t.failed || []).slice(0, 4).map((x) => `${x.name} at ${x.step}: ${String(x.why || '?').slice(0, 200)}${x.shot ? ` (shot ${x.shot})` : ''}`),
        tried: ['nothing (read-only)'], needs: 'the failing game checked as a player (the step and the screenshot on the test laptop)', alert: true });
    }
    if (nowMs - Number(t.endMs || at) > 26 * 3600000) {
      const key = 'playtest-stale';
      const n = streak(key, true);
      problems.push({ key, ticket: '5112', title: `daily play test: no run since ${new Date(at).toISOString().slice(0, 16)}Z`, lines: [], tried: ['nothing'], needs: 'the test laptop\'s launchd io.bitcoinarena.playtest5112 checked', alert: n >= confirm });
    }
  }
  return problems;
}
const groupBy = (xs, k) => { const m = new Map(); for (const x of xs) { const key = k(x); if (!m.has(key)) m.set(key, []); m.get(key).push(x); } return m; };
