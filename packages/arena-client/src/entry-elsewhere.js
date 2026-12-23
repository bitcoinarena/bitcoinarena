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
// seats give one reason with their own times in it
const reasonWithoutTimes = (e) => e.message.replace(/\d+/g, '');

/**
 * `post(url)` to the home seat and, when it refuses or is silent, to `others`: one more seat at a time while they refuse, all of them once one
 * is silent for `headMs`. Answers { seat, answer, asked }: the first that took it, and each URL's own post. Throws the refusal that
 * ENTRY_REFUSALS_FINAL seats give (or all that answered), else the home seat's silence; `unheard` marks a refusal the home seat never gave.
 * `keys` and `verify` (seat-identity.js seatsOf): one vote per seat of the round, however many URLs it has, none for a node of no seat.
 */
export async function postEntryToSeats({ home, others, post, keys, verify, fetcher, bound = false, headMs = ENTRY_HOME_HEAD_MS }) {
  const asked = new Map();
  const ask = (url) => { if (!asked.has(url)) asked.set(url, post(url)); return asked.get(url); };
  let timer;
  const soon = await Promise.race([ask(home).then((answer) => ({ answer }), () => ({})),
    new Promise((res) => { timer = setTimeout(res, headMs, null); })]);
  clearTimeout(timer);
  if ((soon && soon.answer) || !others.length) return { seat: home, answer: await ask(home), asked };

  const seats = await seatsOf([home, ...others], { keys, verify, fetcher, bound, ms: ENTRY_SEAT_PROOF_MS, ask: true });
  const own = seats.find((s) => s.key && s.urls.includes(home));
  const next = seats.filter((s) => s.key && s !== own).map((s) => s.urls[0]);
  const rest = others.filter((u) => !next.includes(u) && !(own && own.urls.includes(u)));
  const voters = next.length ? new Set([home, ...next]) : null;

  return new Promise((resolve, reject) => {
    const refused = [];
    let open = 0, homeError = null;
    const verdict = () => {
      if (!refused.length) return homeError;
      // the reason most of them give; in a tie, one the home seat did not give
      const weight = (r) => 2 * refused.filter((x) => reasonWithoutTimes(x.error) === reasonWithoutTimes(r.error)).length + (r.url === home ? 0 : 1);
      const { error } = refused.reduce((a, b) => (weight(b) > weight(a) ? b : a));
      if (!entryRefused(homeError)) error.unheard = true;
      return error;
    };
    const watch = (url) => {
      open++;
      ask(url).then((answer) => { clearTimeout(timer); resolve({ seat: url, answer, asked }); }, (error) => {
        open--;
        if (url === home) homeError = error;
        if (entryRefused(error) && (!voters || voters.has(url))) refused.push({ url, error });
        // the home seat's silence is not its refusal (kanban #3673): no verdict before it has said or timed out
        if (homeError && (refused.length >= ENTRY_REFUSALS_FINAL || (!open && !next.length && !rest.length))) { clearTimeout(timer); reject(verdict()); }
        else if (!open) one();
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
