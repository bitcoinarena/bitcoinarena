// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// IS THIS ROUND PLAYED IN ITS WINDOW, NOW (the backup rule, spec 5A.5; live 2026-12-23 03:18Z: a Next Block stake was locked in a backup grid's round and every seat refused the entry,
// "this window is played on its primary grid"). A backup is played until its window's primary has its certificate, so a seat's word turns within seconds. The lobby's list is up to a window
// (45 s) old, and a seat keeps the word in its list for up to 30 s more. So the round's own seats are asked beside the join at a door that judges afresh, as the entry door does.
import { receiptsNeeded } from '../../arena-protocol/src/threshold.js';
import { bindsIdentity } from '../../arena-protocol/src/identity-proof.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { provenKeyAt } from './seat-identity.js';

/** An answer is used this long; it is waited for PLAYED_WAIT_MS, for a round listed as a backup PLAYED_WAIT_BACKUP_MS. A round refused so is left out of the choice for PLAYED_OUT_MS: then every list has the seats' new word. */
export const PLAYED_FRESH_MS = 10000, PLAYED_WAIT_MS = 1500, PLAYED_WAIT_BACKUP_MS = 4000, PLAYED_OUT_MS = 80000;
/** What the page says when a stake is kept back for it. True for the backup rule and for any other reason the seats have (a drained federation, a dead grid): the door does not tell them apart. */
export const NOT_PLAYED_WORDS = 'this round takes no stake right now. Nothing was locked, your sats stay in your wallet';
/** The page's own words, or a seat's (server.js playedOf), for such a round. */
export const saysNotPlayed = (why) => /takes no stake right now|played on its primary grid|backup round already holds entries/i.test(String(why || ''));

/**
 * ONE SEAT'S WORD: would it take an entry in this round now? POST /refused-lock with no body: the door keeps a lock only for a round the seat refuses, by the entry door's own rule, and says
 * so before it reads anything - 409 "offers that round", or 400 "that is not a lock" for the empty body. Nothing is locked, kept or counted. true, false, or null for any other answer.
 */
export async function seatTakesRound(base, roundIdHex, { fetcher = fetch, ms = 5000 } = {}) {
  try {
    const r = await fetcher(`${String(base).replace(/\/+$/, '')}/refused-lock?round=${roundIdHex}`, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(ms) });
    if (r.status !== 409 && r.status !== 400) return null;
    const why = String(await r.text()).slice(0, 400);
    return r.status === 409 && /offers that round/.test(why) ? true : r.status === 400 && /^that is not a lock/.test(why) ? false : null;
  } catch { return null; }
}

/**
 * { played: false } once so many of the round's own seats would refuse an entry that too few are left to take one; true once enough would take it; null when too few answered - then the
 * handout and the entry decide, as before. One word a seat, by the key it proves (kept from before the tap, warmHandoutProofs). Never throws. `at`: when it was asked.
 */
export async function playedNow({ roundIdHex, contract, nodes, verify, fetcher = fetch, ms = 5000, now = () => Date.now() }) {
  const at = now(), keys = new Set((contract.nodes || []).map((k) => toHex(k))), said = new Map(), bound = bindsIdentity(contract.protocolVersion); let needed;
  try { needed = receiptsNeeded(contract.gameVerifySlots); } catch { needed = keys.size; }
  if (!keys.size || keys.size < needed) return { played: null, at, seats: 0 };   // a contract that names no seats: nobody can say, and that is no no
  const verdict = () => { const v = [...said.values()], no = v.filter((x) => !x).length; return no > keys.size - needed ? false : v.length - no >= needed ? true : null; };
  await new Promise((done) => {
    let left = nodes.length; if (!left) done();
    for (const n of nodes) Promise.all([seatTakesRound(n, roundIdHex, { fetcher, ms }), provenKeyAt(n, { fetcher, verify, ms, bound })]).then(([takes, key]) => {
      if (takes !== null && key && keys.has(key) && !said.has(key)) said.set(key, takes);
    }, () => { /* that seat says nothing now */ }).then(() => { left -= 1; if (!left || verdict() !== null) done(); });
  });
  return { played: verdict(), at, seats: said.size };
}
