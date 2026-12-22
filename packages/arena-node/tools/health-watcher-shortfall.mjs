// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
/**
 * THE HEALTH WATCHER'S "A ROUND ENDED SHORT OF ATTESTOR WORDS" CHECK (kanban #6095). A seat that took part in a drawn round lists it in
 * GET /duty attestShortfalls once it is VOID and short of words (drawn-attestor.js has the rule), so every answering seat is asked.
 * Each round is said once, the rounds new in one pass in one message, with the drawn seats that owed a word and those not reached;
 * never repeated and never "resolved" (the round leaving a list of 20 changes nothing). A `late` entry (kanban #6169) is a VOID round
 * whose words agree by now: it names no seat, and it never takes the count or the names from a list that found the round short.
 */
const HEX32 = /^[0-9a-f]{64}$/;
// a round that ended longer ago than this is not news, and may be forgotten without being said again. Above the longest market deadline
// (7 days, manifest.js), because a round is listed only once its deadline passed
export const SHORTFALL_NEWS_MS = 8 * 24 * 3600000;
const ROUNDS_SHOWN = 20;   // rounds named in one message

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
function entryOf(e, nowMs) {
  const count = (n) => Number.isInteger(n) && n >= 0 && n <= 16;
  const hex = (x) => typeof x === 'string' && HEX32.test(x);
  if (!e || !hex(e.round) || !count(e.held) || !count(e.needed) || e.needed < 1 || (e.held >= e.needed) !== (e.late === true)) return null;
  if (!Number.isFinite(e.endedAtMs) || e.endedAtMs > nowMs || nowMs - e.endedAtMs > SHORTFALL_NEWS_MS || !Array.isArray(e.owed)) return null;
  const keys = (list) => (Array.isArray(list) ? list.filter(hex).slice(0, 16) : []);
  const late = e.late === true, owed = late ? [] : keys(e.owed), unknown = late ? [] : keys(e.unknown);
  if (!late && !owed.length && !unknown.length) return null;   // a seat lists a short round with at least one seat without a word
  return { round: e.round, game: typeof e.game === 'string' ? e.game.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) : '', held: e.held, needed: e.needed,
    endedAtMs: e.endedAtMs, owed, unknown, late, sourced: late && e.sourced === true };
}

// two seats' lists of one round: a seat in neither `owed` nor `unknown` of a list gave that list's writer a word, and owes nothing
function merged(a, b) {
  // one list found the round short, another saw the words agree: the short one's count and names stay, so one seat cannot take them away
  if (a.late !== b.late) return { ...(a.late ? b : a), agreedLater: true };
  if (a.late) return { ...a, held: Math.max(a.held, b.held), sourced: a.sourced || b.sourced };
  const lacks = (e, k) => e.owed.includes(k) || e.unknown.includes(k);
  return { ...a, held: Math.max(a.held, b.held), owed: [...new Set([...a.owed, ...b.owed])].filter((k) => lacks(a, k) && lacks(b, k)),
    unknown: a.unknown.filter((k) => b.unknown.includes(k)) };
}

export function shortfallProblems(f, st, { problems, nowMs, seatName, appName }) {
  st.told = st.told || {};
  for (const [key, endedAtMs] of Object.entries(st.told)) if (nowMs - endedAtMs > SHORTFALL_NEWS_MS) delete st.told[key];
  const rounds = new Map();
  for (const e of (f.shortfalls || []).map((x) => entryOf(x, nowMs))) {
    if (!e || st.told[`shortfall:${e.round}`]) continue;
    const was = rounds.get(e.round);
    rounds.set(e.round, was ? merged(was, e) : e);
  }
  if (!rounds.size) return;
  const nameOf = (key) => { const s = f.seats.find((x) => x.key === key); return s ? seatName(s.base) : `node ${key.slice(0, 8)}`; };
  const names = (keys) => keys.map(nameOf).join(', ');
  const all = [...rounds.values()].sort((a, b) => b.endedAtMs - a.endedAtMs);
  // a seat not reached is not blamed: its own line, never among those without a word
  const seatsOf = (e) => {
    if (e.late) return [e.sourced ? 'its market has a source of its own, which may have answered late: no seat is named'
      : 'signed late, or not gathered in time: no seat is named'];
    const said = [e.owed.length && `no word from: ${names(e.owed)}`, e.unknown.length && `not reached: ${names(e.unknown)}`].filter(Boolean);
    return [...(said.length ? said : ['no seat lacks a word in every list']), ...(e.agreedLater ? [`another list saw ${e.needed} agree later`] : [])];
  };
  const counted = (e) => (e.late ? `${e.held} words agree now (${e.needed} needed)` : `${e.held} of ${e.needed}`);
  const [first] = all;
  const one = all.length === 1;
  const lines = one ? seatsOf(first)
    : [...all.slice(0, ROUNDS_SHOWN).map((e) => `${e.round.slice(0, 8)} (${appName(e.game)}) ${counted(e)}, ${seatsOf(e).join('; ')}`),
      ...(all.length > ROUNDS_SHOWN ? [`and ${all.length - ROUNDS_SHOWN} more rounds, in GET /duty of the seats`] : [])];
  const words = (e) => {
    if (!e.late) return `${counted(e)} attestor words${e.unknown.length ? ' seen' : ''}`;
    return `${counted(e)}, ${e.sourced ? 'its market has a source of its own' : 'signed late, or not gathered in time'}`;
  };
  const many = () => {
    if (all.every((e) => !e.late)) return 'short of attestor words';
    return all.every((e) => e.late && !e.sourced) ? 'with attestor words signed late, or not gathered in time' : 'with no attestation in time';
  };
  problems.push({ key: one ? `shortfall:${first.round}` : 'shortfalls', once: Object.fromEntries(all.map((e) => [`shortfall:${e.round}`, e.endedAtMs])), ticket: '6095',
    title: one ? `round ${first.round.slice(0, 8)} (${appName(first.game)}) VOID: ${words(first)}` : `${all.length} rounds VOID ${many()}`,
    lines, tried: ['nothing (read-only)'], needs: 'the [attest] lines of those seats read, see #6095', alert: true });
}
