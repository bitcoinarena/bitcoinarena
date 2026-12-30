// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// HOW FAR A STEP REALLY GOT, AND WHETHER IT MAY SAY PASS (kanban #7007): a step was green when its client only loaded, and "PASS" did not say which.
// Every line ends in one word. PLAYED: the player entered, his stake was locked (a free game has none), he really played and the result was signed.
// PLAYED AND PAID: and a winner's wallet, read before and after, holds what the round pays. LOAD ONLY: anything less. A PASS always carries its word;
// VOID, FORFEIT or a missing result is red. Everything here is pure.
export const PAID = 'PLAYED AND PAID', PLAYED = 'PLAYED', LOAD = 'LOAD ONLY';
export const NOT_PLAYED = 'NOT PLAYED: line of the test machine';
// kanban #7007: what a run says when the test machine's own requests did not go out; before an entry it says nothing of the game
const NO_LINE = /no seat answered its rounds list|fetch failed|net::ERR_(INTERNET_DISCONNECTED|NETWORK_CHANGED|NAME_NOT_RESOLVED|CONNECTION_TIMED_OUT|CONNECTION_RESET|TIMED_OUT|ADDRESS_UNREACHABLE)/;
const BEFORE_ENTRY = /^(login and new wallet|game tile|pick a seated round)$/;
export const SEATS_NEEDED = 5;
const FREE = new Set(['opr-free']);
// the seats' and the page's words for a round that paid nobody because it was not played (upper case: the signed words, not a sentence about them)
const BAD_END = /\b(VOID|ENTRY_VOID|FORFEIT(ED)?)\b|Round called off/;

// the outcome words after the signature line, in any case: the hosted Rock Paper Scissors page writes "Result signed by 7 nodes: void"
const SAID = /(?:Result signed by \d+ nodes?:\s*|\bsigned )(delivered|failed|void|entry_void|forfeit(?:ed)?)\b/gi;
const outcomesIn = (text) => [...String(text || '').matchAll(SAID)].map((m) => m[1].toUpperCase());

/** VOID or FORFEIT anywhere a result is written down, or null. `money.why` counts when the money is red (a green one may name the other case). */
export function voidOrForfeit(v) {
  const places = [v.result, v.played && v.played.got && v.played.got.outcome, v.facts && v.facts.outcome, v.money && v.money.state === 'RED' ? v.money.why : null];
  for (const t of places) { const m = BAD_END.exec(String(t || '')); if (m) return m[0]; }
  return outcomesIn(v.result).find((x) => x !== 'DELIVERED' && x !== 'FAILED') || null;
}

const moneyGreen = (v) => !!v.money && v.money.state === 'GREEN';
const moneyOk = (v) => !!v.money && v.money.state !== 'RED';   // PENDING-MONEY: the stake was locked (money.mjs reds a missing lock first)
// one signed word per player: "Result signed by 7 nodes" as the client says it, or "signed DELIVERED by 7 nodes" read from the committee
const signedSaid = (text) => (String(text || '').match(/Result signed by \d+ node|\bsigned (DELIVERED|FAILED) by \d+ node/gi) || []).length;

/** What the step did, each only from evidence in its verdict: { entered, staked, played, signed, paid }. */
export function didOf(name, v) {
  const free = FREE.has(name), f = v.facts || {}, p = v.played || {}, got = p.got || {};
  // Next Block: ticks run also while the truck stands at its door (21 of 21 runs had no throttle, kanban #7004), so it was driven only when the driver
  // saw it move and the seats hold the throttle
  const gasSeats = ((v.steer && v.steer.seats) || []).filter((x) => / gas [1-9]\d*\//.test(String(x))).length;
  let signed, played;
  if (free) { signed = !!f.signed; played = !!f.played && ['DELIVERED', 'FAILED'].includes(f.played.outcome) && f.played.keys >= 3 && f.played.ticks > 60 && Number(f.played.score) > Number(f.minScore || 0); }
  else if (name === 'nextblock-paid') {
    signed = !!(got.ok && got.final && ['DELIVERED', 'FAILED'].includes(got.outcome));
    played = p.ticks > 0 && !!(p.over || (p.steer && p.steer.end)) && !!(p.steer && p.steer.moved) && gasSeats >= SEATS_NEEDED;
  } else if (name === 'updown-paid') {
    // green money holds the attested side and two filled orders; while the money is on its way only the page's signed line counts
    signed = moneyGreen(v) || signedSaid(v.result) >= 1;
    played = moneyGreen(v) || (moneyOk(v) && /You won|You lost/i.test(String(v.result || '')));
  } else {
    signed = moneyGreen(v) || signedSaid(v.result) >= 2;
    // both chose in this run's own page, and the outcomes are those of a played table
    played = !!(v.moved && v.moved.A && v.moved.B) && (moneyGreen(v) || (moneyOk(v) && outcomesIn(v.result).some((x) => x === 'DELIVERED' || x === 'FAILED')));
  }
  const staked = free ? true : moneyOk(v);
  const entered = free ? !!f.entered : staked;
  const paid = !free && moneyGreen(v) && (v.money.players || []).some((x) => Number.isFinite(x.beforeSat) && Number.isFinite(x.afterSat) && x.afterSat > x.beforeSat);
  return { entered, staked: entered && staked, played, signed, paid };
}

/** The line's word (pure). */
export function wordOf(name, v) {
  const d = didOf(name, v);
  return d.entered && d.staked && d.played && d.signed ? (d.paid ? PAID : PLAYED) : LOAD;
}

/** What is missing for PLAYED, in words. */
export function missingOf(name, v) {
  const d = didOf(name, v), names = { entered: 'no entry', staked: 'no stake locked', played: 'not really played', signed: 'no signed result' };
  return Object.keys(names).filter((k) => !d[k] && !(FREE.has(name) && k === 'staked')).map((k) => names[k]);
}

/** A reload line is only itself when the lobby was reloaded before the table closed (so before a move is opened) and the entry stood after it. The record
 *  read is the page's own, which a reload does not wipe: that the entry counts is proven by A winning and being paid. */
export function reloadWhy(name, v) {
  if (name !== 'rps-reload') return null;
  const r = v.reload;
  if (!r) return 'the lobby was not reloaded while the round ran';
  if (!(r.closeMs > 0)) return 'the close of the reloaded table is not known';
  if (!(r.atMs < r.closeMs)) return 'the lobby was reloaded after the table had closed';
  if (!r.entryBefore) return 'no entry was held before the reload';
  return r.entryAfter === r.entryBefore ? null : `the entry is not in the page's record after the reload (${String(r.entryBefore).slice(0, 8)} before, ${r.entryAfter ? String(r.entryAfter).slice(0, 8) : 'none'} after)`;
}

/** -> { verdict: 'PASS' | 'FAIL' | 'PENDING', word, why }. A step's own `ok` can only be taken back here, never given. */
export function judge(name, v) {
  const word = wordOf(name, v), bad = voidOrForfeit(v);
  if (!bad && !v.ok && !v.pending && !v.money && BEFORE_ENTRY.test(String(v.step || '')) && NO_LINE.test(String(v.why || ''))) return { verdict: 'NOT PLAYED', word: NOT_PLAYED, why: v.why };
  if (bad) return { verdict: 'FAIL', word, why: `${bad}: a round that was not played to a signed result${v.why ? ` (${v.why})` : ''}` };
  if (!v.ok && !v.pending) return { verdict: 'FAIL', word, why: v.why || 'failed' };
  if (!v.pending && word === LOAD) return { verdict: 'FAIL', word, why: `less was done than playing: ${missingOf(name, v).join(', ')}` };
  const reload = reloadWhy(name, v);
  if (reload) return { verdict: 'FAIL', word, why: reload };
  return v.pending ? { verdict: 'PENDING', word, why: v.why } : { verdict: 'PASS', word, why: null };
}

/** The verdict a step goes into the run with: `ok` only for a PASS, `pending` only while nothing is wrong, `word` always. */
export function judged(name, v) {
  const j = judge(name, v), out = { ...v, ok: j.verdict === 'PASS', word: j.word, why: j.why };
  if (j.verdict !== 'PENDING') { delete out.pending; delete out.pendingMoney; delete out.pendingDay; }
  return out;
}

/** One line of the log, the report and the alert. */
export const lineOf = (s) => (/^NOT (PLAYED|JUDGED)/.test(s.word || '') ? `${s.name}: ${s.word} - ${s.why}` : `${s.name}: ${s.ok ? 'PASS' : s.pending ? 'PENDING' : 'FAIL'} ${s.word || '(how far not told)'}${s.ok || !s.why ? '' : ` - ${s.why}`}`);

// ------------------------------------------------------------ the Orange Pill Run day, signed after it ends

/**
 * A free day run against the seats' GET /day-board answers (pure; `boards` null where a seat did not answer). -> { state: 'GREEN' | 'PENDING' | 'RED', why, signedBy }.
 * GREEN: `needed` seats hold it on their final board, signed, with the score and end the player's browser had.
 */
export function dayVerdict(item, boards, { nowMs, maxMs, needed = SEATS_NEEDED }) {
  const rows = boards.map((b) => (b && b.final === true && Array.isArray(b.runs) ? b.runs.find((r) => r && r.entryId === item.entry && r.signed === true) : null)).filter(Boolean);
  const alike = rows.filter((r) => Number(r.score) === Number(item.score) && r.outcome === item.outcome), other = rows.filter((r) => !alike.includes(r));
  if (alike.length >= needed) return { state: 'GREEN', why: null, signedBy: alike.length };
  if (other.length >= needed) return { state: 'RED', why: `the seats signed score ${other[0].score} ${other[0].outcome}, the player had ${item.score} ${item.outcome}`, signedBy: alike.length };
  const why = `${alike.length} of ${needed} seats have signed the run of entry ${String(item.entry).slice(0, 8)}`;
  return nowMs > item.dayEndMs + maxMs ? { state: 'RED', why: `no signed result: ${why}`, signedBy: alike.length } : { state: 'PENDING', why: `the day's result is signed after the day ends; ${why}`, signedBy: alike.length };
}

// ------------------------------------------------------------ a report nobody writes any more

export const SILENT_MS = 3600000;
/** A report's state (pure): 'running' stands only while something was written in the last hour, else 'stopped'. */
export function reportState(report, nowMs) {
  if (!report || report.state !== 'running') return report ? report.state : null;
  const wrote = Math.max(Number(report.updatedAt) || 0, Number(report.writtenMs) || 0, Number(report.runAt) || 0);
  return nowMs - wrote > SILENT_MS ? 'stopped' : 'running';
}
