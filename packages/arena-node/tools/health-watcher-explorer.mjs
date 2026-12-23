// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HEALTH WATCHER'S EXPLORER (kanban #6980: the explorer stored no entry for eleven days and nobody was told). Each pass reads its newest
// order and the orders the seats hold after it:
//   explorer-behind   two seats or more hold entries newer than its newest one, older than 15 minutes
//   explorer-unread   its list does not answer: UNKNOWN, an open alert stays open
// And what its Worker says of itself at GET /api/reads (kanban #7021: its walk back stood on one window and only its own log said so):
//   explorer-read:<name>  one of its reads failed three runs in a row (a run a minute), with the error's text
//   explorer-walk         its walk back through the older orders has not moved for 10 minutes and is not done
// Read only: plain GETs on public routes.
//
//   HW_EXPLORER_URL=<its base address>   nothing set, nothing checked
//   HW_EXPLORER_LAG_MIN=15               how old a seat's entry is before the explorer must hold it (it reads once a minute)
//   HW_EXPLORER_MIN_BEHIND=2             one entry alone may be one it rightly refuses
//   HW_EXPLORER_STILL_MIN=10             how long its walk back may stand in one place

const n = (v, d) => (v != null && v !== '' ? Number(v) : d);

export function explorerConfig(env = process.env) {
  return { url: String(env.HW_EXPLORER_URL || '').trim().replace(/\/+$/, ''), lagMs: n(env.HW_EXPLORER_LAG_MIN, 15) * 60000,
    minBehind: n(env.HW_EXPLORER_MIN_BEHIND, 2),
    stillMs: n(env.HW_EXPLORER_STILL_MIN, 10) * 60000 };
}

// how far back its list is asked: `since` there is SECONDS BACK, not a time (a time filtered nothing and each pass counted every row)
const BACK_S = 4 * 3600;
const SLACK_MS = 2 * 60000;   // the seats' stored times of one entry differ by this much at most
const AGREE = 2;              // as the explorer stores one
const READ_RUNS = 3;          // three failing minutes
const READ_STALE_MS = 5 * 60000;   // an older failure is from runs that stopped: not said again, and not resolved either

/** What the Worker says of its reads; null when it has no such address or does not answer. */
async function readOwn(get, c) {
  const a = await get(c.url, '/api/reads', 15000);
  const b = a && a.ok && a.body;
  return b && b.walk && typeof b.walk === 'object' && b.reads && typeof b.reads === 'object' ? { now: Number(b.now), walk: b.walk, reads: b.reads } : null;
}

/** `get(base, path, ms)` -> { ok, body | why }, the watcher's own. `seats`: their base addresses. */
export async function readExplorer(get, c, seats, nowMs) {
  // always the same address, so the explorer keeps one count for it, over the last four hours' rows only
  const sinceMs = nowMs - BACK_S * 1000;
  const list = await get(c.url, `/api/recent?marked=1&kind=order&since=${BACK_S}&limit=1`, 20000);
  const own = await readOwn(get, c);
  const said = own ? { own } : {};
  if (!list.ok || !Array.isArray(list.body && list.body.txs)) return { error: String((list && list.why) || 'no list in its answer').slice(0, 160), ...said };
  const newestMs = Number(list.body.txs[0] && list.body.txs[0].storedMs) || null;
  // only what came after its newest one: a seat lists oldest first, so a long list cannot hide the newer ones
  const from = newestMs == null ? sinceMs : newestMs + SLACK_MS;
  const held = new Map();
  let seatsRead = 0;
  for (let i = 0; i < seats.length; i += 4) {
    await Promise.all(seats.slice(i, i + 4).map(async (base) => {
      const a = await get(base, `/txs?since=${from}&limit=500`, 15000);
      if (!a.ok || !Array.isArray(a.body && a.body.txs)) return;
      seatsRead++;
      for (const t of a.body.txs) {
        if (!t || typeof t.id !== 'string' || !(Number(t.storedMs) >= from)) continue;
        if (!held.has(t.id)) held.set(t.id, new Map());
        held.get(t.id).set(base, Number(t.storedMs));
      }
    }));
  }
  // each entry at the time the second seat had it
  const entries = [...held.values()].filter((by) => by.size >= AGREE).map((by) => [...by.values()].sort((a, b) => a - b)[AGREE - 1]).sort((a, b) => a - b);
  return { sinceMs, newestMs, seatsRead, entries, ...said };
}

const hm = (ms) => new Date(Number(ms)).toISOString().slice(5, 16).replace('T', ' ');

/** The entries the explorer should hold by now and does not. */
export const behindOf = (r, c, nowMs) => r.entries.filter((ms) => ms <= nowMs - c.lagMs);

// its own reads and walk (kanban #7021)
function assessOwn(own, c, problems, st, nowMs) {
  const rest = { ticket: '7021', tried: ['nothing (read-only)'], needs: 'the explorer\'s Worker looked at, see #7021' };
  if (!own) {
    for (const key of Object.keys(st.alerts)) if (key === 'explorer-walk' || key.startsWith('explorer-read:')) problems.push({ ...rest, key, title: 'explorer reads: not known this pass', alert: false });
    return;
  }
  for (const [what, e] of Object.entries(own.reads)) {
    if (!(e && Number(e.runs) >= READ_RUNS)) continue;
    problems.push({ ...rest, key: `explorer-read:${what}`, alert: own.now - Number(e.at) < READ_STALE_MS, lines: [String(e.why).slice(0, 200)],
      title: `explorer's ${what} read fails, ${e.runs} runs in a row` });
  }
  const w = own.walk;
  if (w.done || w.at == null) { delete st.explorerWalk; return; }
  const place = `${w.at}/${w.lo ?? ''}`;
  if (!st.explorerWalk || st.explorerWalk.place !== place) { st.explorerWalk = { place, sinceMs: nowMs }; return; }
  const still = nowMs - st.explorerWalk.sinceMs;
  if (still < c.stillMs) return;
  problems.push({ ...rest, key: 'explorer-walk', alert: true, lines: [], title: `explorer's walk back has not moved for ${Math.floor(still / 60000)} min, at ${hm(w.at)} UTC` });
}

/** The problems of one pass. `r` null: not read. `st` is the watcher's kept state. */
export function assessExplorer(r, c, problems, streak, st, nowMs, confirm) {
  if (!r || !c.url) return;
  assessOwn(r.own || null, c, problems, st, nowMs);
  // an open alert of something not known this pass is neither repeated nor resolved
  const hold = () => { if (st.alerts['explorer-behind']) problems.push({ key: 'explorer-behind', ticket: '6980', title: 'explorer: not known this pass', alert: false }); };
  if (r.error) {
    const count = streak('explorer-unread', true);
    problems.push({ key: 'explorer-unread', ticket: '6980', title: 'explorer UNKNOWN: its list does not answer', lines: [r.error], tried: ['nothing (read-only)'], needs: 'the explorer checked, see #6980', alert: count >= confirm });
    hold();
    return;
  }
  if (r.seatsRead < AGREE) { hold(); return; }   // the seats' own alerts say that
  const behind = behindOf(r, c, nowMs);
  if (behind.length < c.minBehind) return;
  const count = streak('explorer-behind', true);
  const since = r.newestMs == null ? `before ${hm(r.sinceMs)}` : hm(r.newestMs);
  problems.push({ key: 'explorer-behind', ticket: '6980', alert: count >= confirm, tried: ['nothing (read-only)'], needs: 'the explorer\'s own log and database read, see #6980',
    title: `explorer stores no entry since ${since} UTC`,
    lines: [`the seats hold ${behind.length} newer entries older than ${Math.round(c.lagMs / 60000)} min, the first of ${hm(behind[0])} UTC`] });
}

/** The plain log line. */
export function explorerLine(r, c, nowMs) {
  if (!r) return null;
  const w = r.own && r.own.walk, failing = r.own ? Object.entries(r.own.reads).filter(([, e]) => e && e.runs > 0).map(([what]) => what) : [];
  const own = !r.own ? '' : `, walk ${w.done ? 'done' : w.at == null ? 'not started' : `at ${hm(w.at)}`}${failing.length ? `, failing: ${failing.join(', ')}` : ''}`;
  if (r.error) return `UNKNOWN${own}`;
  return `newest order ${r.newestMs == null ? `before ${hm(r.sinceMs)}` : hm(r.newestMs)} UTC, ${behindOf(r, c, nowMs).length} behind (${r.seatsRead} seats read)${own}`;
}
