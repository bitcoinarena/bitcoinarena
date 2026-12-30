#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// PAID ROUNDS NOT SETTLED 20 MINUTES AFTER THEY CLOSED (kanban #8214), said before a stake lock can run out. Read only, public doors:
//   GET <seat>/settled?since=<ms>        one request per seat and pass: the settlements and the closed rounds with a stake lock
//   GET <seat>/api/round-result?round=   only for a round no seat has begun to settle: does it pay anything at all?
//
//   HW_UNSETTLED_MINUTES=20   in the health watcher; 0: the check is off
//   node tools/unsettled-rounds.mjs <seat url> [more] [--minutes 20]     exit 1 with problems, 0 without

import { pathToFileURL } from 'node:url';
import { REFUNDS } from '../../arena-protocol/src/payout.js';

const BACK_MS = 24 * 3600 * 1000, MIN = 60000, ROWS = 500;

/** A round no seat began to settle pays nothing: fewer than two players, or every one of them only gets the stake back. */
const paysNothing = (outcomes) => !!outcomes && (outcomes.length < 2 || outcomes.every((o) => REFUNDS.includes(o)));

// ---------------------------------------------------------------- THE READ
/** The players' outcomes of one round (null: not decided), seated entries only; null when the seat gives no result. */
async function outcomesOf(get, base, id) {
  try {
    const a = await get(base, `/api/round-result?round=${id}`, 15000);
    return a.ok && Array.isArray(a.body?.players) ? a.body.players.filter((p) => p.seated !== false).map((p) => p.outcome ?? null) : null;
  } catch { return null; }
}

/**
 * The candidates: rounds no seat names ACCEPTED, older than `minutes`. `clear`: rounds found earlier to pay nothing - not asked again,
 * so that `most` result requests a pass reach every other one. `first`: the oldest time seen for each round not yet ACCEPTED - a seat
 * rewrites a settlement row's time each time it writes the row, so without it a round tried again and again would stay young.
 */
export async function readUnsettled(get, seats, nowMs, { minutes = 20, most = 12, clear = [], first = {} } = {}) {
  const read = { asked: 0, silent: 0, noDoor: 0, cut: false, listed: 0, candidates: 0, left: 0, clear: [], first: {}, rounds: [] };
  if (!(minutes > 0)) return read;
  const byId = new Map();
  for (const base of seats.slice(0, 3)) {
    read.asked++;
    let rows = null;
    try { const a = await get(base, `/settled?since=${nowMs - BACK_MS}`, 20000); if (a.ok && Array.isArray(a.body?.rounds)) rows = a.body.rounds; else if (a.why === 'HTTP 404') read.noDoor++; } catch { /* silent */ }
    if (!rows) { read.silent++; continue; }
    if (rows.length >= ROWS) read.cut = true;
    for (const r of rows) {
      const k = byId.get(r.id) || { id: r.id, states: {}, sinceMs: Infinity, seat: base };
      k.states[base] = r.state;
      k.sinceMs = Math.min(k.sinceMs, Number(r.madeMs));
      byId.set(r.id, k);
    }
  }
  read.listed = byId.size;
  // kept over a pass in which its seat is silent, dropped with the 24 hours or once it is ACCEPTED
  read.first = Object.fromEntries(Object.entries(first).filter(([, ms]) => nowMs - ms <= BACK_MS));
  for (const k of byId.values()) {
    if (Object.values(k.states).includes('ACCEPTED')) delete read.first[k.id];
    else read.first[k.id] = k.sinceMs = Math.min(k.sinceMs, read.first[k.id] ?? Infinity);
  }
  const known = new Set(clear), unbegun = [];
  for (const k of [...byId.values()].sort((a, b) => a.sinceMs - b.sinceMs)) {
    const states = Object.values(k.states);
    if (states.includes('ACCEPTED') || !(nowMs - k.sinceMs > minutes * MIN)) continue;
    read.candidates++;
    if (!states.every((s) => s === 'NONE')) read.rounds.push({ id: k.id, states: k.states, sinceMs: k.sinceMs, outcomes: null });
    else if (known.has(k.id)) read.clear.push(k.id);
    else unbegun.push(k);
  }
  read.left = Math.max(0, unbegun.length - most);
  for (const k of unbegun.slice(0, most)) read.rounds.push({ id: k.id, states: k.states, sinceMs: k.sinceMs, outcomes: await outcomesOf(get, k.seat, k.id) });
  return read;
}

// ---------------------------------------------------------------- THE JUDGEMENT
const counts = (list) => [...list.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map())];

/**
 * One problem per round that should have been settled; one for the whole pass when no seat answers. A seat answering 404 is there and
 * has no such list: with one of those and no list at all nothing is said (a wrong address shows as rounds not listed).
 */
export function assessUnsettled(read, cfg, problems, streak, st, nowMs) {
  if (!(cfg?.minutes > 0) || !read) return;
  const add = (key, title, alert, lines) => problems.push({ key, ticket: '8214', title, lines, alert,
    tried: ['nothing (read-only)'], needs: 'the settlement checked before the stake lock runs out, see #8214' });
  if (read.error || (read.asked && read.silent === read.asked)) {
    if (!read.noDoor) add('unsettled-unread', 'settlement states not read', streak('unsettled-unread', true) >= (cfg.confirm || 2), [read.error || `asked ${read.asked} seats, none answered`]);
    return;
  }
  const clear = [...read.clear];
  for (const r of read.rounds) {
    const states = Object.values(r.states), unbegun = states.every((s) => s === 'NONE');
    if (unbegun && paysNothing(r.outcomes)) { clear.push(r.id); continue; }
    const result = !unbegun ? '' : r.outcomes ? `; outcomes ${counts(r.outcomes).map(([o, n]) => `${o ?? 'undecided'} ${n}`).join(', ')}` : '; result not read';
    // said at once: the minutes a round has waited are the confirmation
    add(`unsettled:${r.id.slice(0, 16)}`, `round ${r.id.slice(0, 16)} not settled, ${Math.floor((nowMs - r.sinceMs) / MIN)} min: ${counts(states).map(([s, n]) => `${s} at ${n}`).join(', ')}${result}`,
      true, [`round ${r.id}`]);
  }
  st.unsettled = { clear, first: read.first };
}

// ---------------------------------------------------------------- BY HAND
async function main(argv) {
  const at = argv.indexOf('--minutes'), minutes = at < 0 ? 20 : Number(argv[at + 1]);
  const seats = argv.filter((a, i) => /^https?:\/\//.test(a) && (at < 0 || i !== at + 1)).map((a) => a.replace(/\/+$/, ''));
  if (!seats.length || !(minutes > 0)) { console.error('use: node tools/unsettled-rounds.mjs <seat url> [more] [--minutes 20]'); return 2; }
  const get = async (base, path, ms) => {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(ms) });
    return r.ok ? { ok: true, body: await r.json() } : { ok: false };
  };
  const nowMs = Date.now(), read = await readUnsettled(get, seats, nowMs, { minutes }), problems = [];
  assessUnsettled(read, { minutes, confirm: 1 }, problems, () => 1, {}, nowMs);
  for (const p of problems) console.log(p.title);
  if (!problems.length) console.log(`0 problems, ${read.listed} rounds read, ${read.candidates} candidates`);
  if (read.left || read.cut || read.silent) console.log(`not complete: ${read.left} candidates not asked, ${read.silent} seats silent${read.cut ? `, a seat answered only its newest ${ROWS}` : ''}`);
  return problems.length ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
