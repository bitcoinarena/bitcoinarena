// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE HOME SEAT IS ONE SEAT (kanban #7028). After the stake is locked the entry went to it alone: one that refused it or stayed silent ended
// the join, and a try again went to it again. The same bytes go to the round's other seats then - a seat takes an entry twice as once, and
// one lock is still one entry. A home seat that takes it within ENTRY_HOME_HEAD_MS: nobody else is asked.
import { seatsOf } from './seat-identity.js';

export const ENTRY_HOME_HEAD_MS = 3000;
const ENTRY_SEAT_PROOF_MS = 2000;
// two seats of seven may lie, so three that refuse hold an honest one
const ENTRY_REFUSALS_FINAL = 3;
const entryRefused = (e) => /^the node refused the entry/.test(String(e && e.message));
// a seat still behind on the round has said nothing about the entry
const entryNotReady = (words) => /publish the handout first|that round is not seated yet/.test(String(words));
// seats give one reason with their own times in it
const reasonWithoutTimes = (words) => String(words).replace(/\d+/g, '');

/** The words ENTRY_REFUSALS_FINAL of `said` refuse with, times apart, or null; a seat still behind on the round is not counted. */
export function entryRefusalOfThree(said) {
  const ready = said.filter((w) => !entryNotReady(w));
  return ready.find((w) => ready.filter((x) => reasonWithoutTimes(x) === reasonWithoutTimes(w)).length >= ENTRY_REFUSALS_FINAL) || null;
}

/**
 * `post(url, tries)` to the home seat and, when it refuses or is silent, to `others`. A seat of the round is one that proved a key of `keys`
 * (`verify`: seat-identity.js seatsOf), one address each, and the home seat: one more of them at a time while they refuse, all addresses once
 * one is silent for `headMs`. An address that proved none is asked once (`tries` 1) and decides nothing: it never becomes the home seat, and
 * its refusal is not counted.
 *
 * Answers { seat, answer, asked, byHome, voters }: `seat` the home seat from here, `byHome` whether the home seat itself took it, `voters` the
 * addresses of seats of the round (unset when the home seat answered in time). Throws the refusal of ENTRY_REFUSALS_FINAL seats of the round
 * (`agreed`), or of those that refused once every address has answered or timed out, else the home seat's silence; `unheard` marks a refusal
 * the home seat never gave.
 */
export async function postEntryToSeats({ home, others, post, keys, verify, fetcher, bound = false, headMs = ENTRY_HOME_HEAD_MS }) {
  const asked = new Map();
  const ask = (url, tries) => { if (!asked.has(url)) asked.set(url, post(url, tries)); return asked.get(url); };
  const atHome = ask(home).then((answer) => ({ seat: home, answer, asked, byHome: true }));
  // the home seat's yes and nothing else: its no leaves the others to speak
  const homeTakes = atHome.catch(() => new Promise(() => {}));
  let timer;
  const soon = await Promise.race([atHome.catch(() => 'no'), new Promise((res) => { timer = setTimeout(res, headMs, null); })]);
  clearTimeout(timer);
  if (!others.length) return atHome;
  if (soon && soon !== 'no') return soon;

  // the proofs never hold back the home seat's own yes
  const seats = await Promise.race([seatsOf([home, ...others], { keys, verify, fetcher, bound, ms: ENTRY_SEAT_PROOF_MS, ask: true }), homeTakes]);
  if (!Array.isArray(seats)) return seats;
  const own = seats.find((s) => s.key && s.urls.includes(home));
  const next = seats.filter((s) => s.key && s !== own).map((s) => s.urls[0]);
  const voters = new Set([home, ...next]);
  const rest = others.filter((u) => !voters.has(u) && !(own && own.urls.includes(u)));

  return new Promise((resolve, reject) => {
    const refused = [];
    let open = 0, seatsOpen = 0, homeError = null, held = null, wait = null, done = false;
    const end = (how, value) => { done = true; clearTimeout(timer); clearTimeout(wait); how(value); };
    // only an address of no proven seat says it holds it: the join stands, the home seat stays
    const elsewhere = () => end(resolve, { seat: home, answer: held, asked, byHome: false, voters });
    const verdict = () => {
      if (!refused.length) return homeError;
      // the reason most of them give; in a tie, one the home seat did not give
      const weight = (r) => 2 * refused.filter((x) => reasonWithoutTimes(x.error.message) === reasonWithoutTimes(r.error.message)).length + (r.url === home ? 0 : 1);
      const { error } = refused.reduce((a, b) => (weight(b) > weight(a) ? b : a));
      if (!entryRefused(homeError)) error.unheard = true;
      if (refused.length >= ENTRY_REFUSALS_FINAL) error.agreed = true;
      return error;
    };
    const settle = () => {
      // the home seat's silence is not its refusal (kanban #3673): no verdict before it has said or timed out
      if (homeError && refused.length >= ENTRY_REFUSALS_FINAL) end(reject, verdict());
      else if (held && !seatsOpen && !next.length) elsewhere();
      else if (homeError && !open && !next.length && !rest.length) end(reject, verdict());
      else if (!open) one();
    };
    const watch = (url) => {
      const seat = voters.has(url);
      open++; if (seat) seatsOpen++;
      ask(url, seat ? undefined : 1).then((answer) => {
        open--; if (seat) seatsOpen--;
        if (done) return;
        if (seat) return end(resolve, { seat: url, answer, asked, byHome: url === home, voters });
        // a seat of the round that takes it too is the one the run goes to: it has `headMs`
        if (!held) { held = answer; wait = setTimeout(() => { if (refused.length < ENTRY_REFUSALS_FINAL) elsewhere(); }, headMs); }
        settle();
      }, (error) => {
        open--; if (seat) seatsOpen--;
        if (done) return;
        if (url === home) homeError = error;
        if (seat && entryRefused(error) && !entryNotReady(error.message)) refused.push({ url, error });
        settle();
      });
    };
    const all = () => { clearTimeout(timer); for (const url of [...next.splice(0), ...rest.splice(0)]) watch(url); };
    const one = () => {
      if (!next.length) return all();
      clearTimeout(timer);
      watch(next.shift());
      timer = setTimeout(all, headMs);
    };
    watch(home);
    if (!soon) all();
  });
}
