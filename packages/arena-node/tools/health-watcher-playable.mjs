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
 * A client a seat refuses (`refused`, past a limit, kanban #6147) reads no protocol version: the alerts above never advise a replacement at its
 * version. The watcher's alerts about an app with nothing to play keep their advice and name the refusal in one more line (refusalHint).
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
// the play test's lines (kanban #5112, #6044): an alert for one of them stays open while a run does not test it
/** kanban #8439 (owner 2027-01-01): games taken out of the lobby. Nobody can join them: no alert about their rounds. */
export const OUT_OF_LOBBY = new Set(['rock-paper-scissors']);
export const PLAYTEST_LINES = ['updown-paid', 'nextblock-paid', 'opr-free'];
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
      if (OUT_OF_LOBBY.has(game)) continue;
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

/** kanban #7007: one step of the play test as it is said: PASS only with its word (PLAYED, PLAYED AND PAID, LOAD ONLY), whatever a step's kit told. */
export function playStepWords(x) {
  if (x.void) return `${x.name} DOES NOT COUNT (a seat restarted) ${x.word || ''}`.trim();
  const open = x.step === 'money' ? 'PENDING-MONEY' : 'PENDING';
  if (!x.word) return `${x.name} ${x.ok ? 'ran' : x.pending ? open : 'FAIL'} (an older kit: how far is not told)`;
  return `${x.name} ${x.ok ? 'PASS' : x.pending ? open : 'FAIL'} ${x.word}`;
}
/** Two questions. `stopped`: a kit that writes at every tick wrote nothing for an hour. `stale`: no run has ended for 26 h, however often it writes. */
export function playSilence(t, nowMs) {
  const ended = Math.max(Number(t.endMs) || 0, Number(t.atMs) || 0), wrote = Math.max(Number(t.writtenMs) || 0, ended);
  return { wrote, ended, stopped: !!t.writtenMs && nowMs - wrote > 3600000, stale: nowMs - ended > 26 * 3600000 };
}

/** One line per game and day for the pass's log. */
export function playableLines(f, nowMs = f.nowMs || Date.now()) {
  const t = f.playtest && f.playtest.kind === 'playtest-5112' ? f.playtest : null;
  const s = t ? playSilence(t, nowMs) : null;
  const pt = t ? [`play test ${new Date(Number(t.atMs)).toISOString().slice(5, 16)}Z (${t.trigger}): ${s.stopped ? `STOPPED, nothing written since ${new Date(s.wrote).toISOString().slice(5, 16)}Z; its last run: ` : s.stale ? `NO RUN ENDED since ${new Date(s.ended).toISOString().slice(5, 16)}Z; the last one: ` : ''}${(t.steps || []).map(playStepWords).join(', ') || 'no step'}`] : [];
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

/**
 * One more line, or none, for an alert that finds nothing of app `name` to play: the latest refusal of a client of that name any seat still
 * says. A hint, never the cause: a kept refusal can be of an older version or of another developer's game, so the alert's advice stays.
 */
export function refusalHint(dutyBodies, name) {
  const bodies = (dutyBodies || []).filter(Boolean), days = bodies.flatMap((d) => d.days || []);
  const keys = new Set([name, ...days.flatMap((x) => x.apps || []).filter((a) => a.name === name).map((a) => a.app)]);   // notPosted names the duty's key
  const [last] = [
    ...days.flatMap((x) => x.clientCheck || []).filter((x) => x.game === name),
    ...bodies.flatMap((d) => d.notPosted || []).filter((x) => keys.has(x.game)),
    ...bodies.flatMap((d) => d.clientRefusals || []).filter((x) => gameOfRefusal(x) === name),
  ].filter((x) => x.refused).sort((a, b) => Number(b.atMs || 0) - Number(a.atMs || 0));
  if (!last) return [];
  const at = last.atMs ? `, last at ${new Date(Number(last.atMs)).toISOString().slice(5, 16).replace('T', ' ')}Z` : '';   // a held series has no time
  return [`also seen: ${last.why} (refused${at})`];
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
      const first = g.series.filter((x) => Number(x.startMs) === g.firstStartMs), refused = first.every((x) => x.refused);
      problems.push({ key, ticket: '5114', title: `${nameOf(g.game)} ${md(day)}: first round ${hm(g.firstStartMs)}Z ${s === false ? 'not seated' : 'not listed'} ${Math.round((g.firstStartMs - nowMs) / 60000)} min before start`,
        lines: [`${g.series.length} series held, protocol ${g.protocols.join('/')}`, ...(refused ? [first[0].why] : [])], tried: ['nothing (read-only)'],
        needs: refused ? REFUSED_FIX : fix(g.game, day), alert: n >= confirm });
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
    // ONE ALERT PER LINE, NOT PER RUN (kanban #6044): keyed by the run, every new run made the last one RESOLVED while its line was red
    // again (12-21: nextblock-paid red at 13:20, 14:31 and 15:23Z, each said RESOLVED). A line is resolved only once a later run passed
    // it; a line the newest run did not test is still seen (alert false), so its alert stays open.
    const tested = new Set((t.steps || []).map((x) => String(x.name)));
    for (const x of t.failed || []) {
      // kanban #6079: a red money verdict comes later than its run, so it is an alert of its own
      const key = `playtest:${x.name}${x.step === 'money' ? ':money' : ''}`;
      streak(key, true);
      problems.push({ key, ticket: '5112', title: `daily play test FAILED: ${x.name} (${t.trigger}, ${hm(at)}Z)`,
        lines: [`${x.name}${x.word ? ` ${x.word}` : ''} at ${x.step}: ${String(x.why || '?').slice(0, 200)}${x.shot ? ` (shot ${x.shot})` : ''}`],
        tried: ['nothing (read-only)'], needs: 'the failing game checked as a player (the step and the screenshot on the test laptop)', alert: true });
    }
    for (const name of PLAYTEST_LINES) if (!tested.has(name)) problems.push({ key: `playtest:${name}`, ticket: '5112', title: `play test: ${name} not in the newest run`, alert: false });
    const silence = playSilence(t, nowMs);
    if (silence.stopped || silence.stale) {
      const key = 'playtest-stale';
      const n = streak(key, true);
      problems.push({ key, ticket: '5112', title: silence.stopped ? `daily play test STOPPED: nothing written since ${new Date(silence.wrote).toISOString().slice(0, 16)}Z` : `daily play test: no run since ${new Date(silence.ended).toISOString().slice(0, 16)}Z`, lines: [], tried: ['nothing'], needs: 'the test laptop\'s launchd io.bitcoinarena.playtest5112 checked', alert: n >= confirm });
    }
  }
  return problems;
}
const groupBy = (xs, k) => { const m = new Map(); for (const x of xs) { const key = k(x); if (!m.has(key)) m.set(key, []); m.get(key).push(x); } return m; };
