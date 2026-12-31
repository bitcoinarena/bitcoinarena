// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A HEAD-TO-HEAD ENTRY REACHES EVERY SEAT OF ITS ROUND (kanban #1068). The player's client posts the handout, the entry and the locks to each seat
// once, and nothing else carried them: a post that was lost, or an entry that came before its handout had landed, left that seat short of the
// entry for good (measured over 7 days on 7 of the 14 seats: 18 of 114 two-entry rounds). A seat short of one entry decides the round without it
// (VOID, there is no second player), then answers a settlement plan with "no loser's lock is claimed", and two rounds' plans stopped at 4 of 5.
//
// So a seat that took an entry or a lock from a client hands it on to the round's other seats, through their ordinary doors: each seat checks
// it there as it checks a client's copy, entry close included, so this adds no trust in the seat that hands it. Only a copy from a client is
// handed on (RELAY_HEADER marks a seat's), and only to a seat that does not hold it. A market has its own way (order-batch.js replayOrder), and a
// replayed game's client sends its entry again with its batches.
import { peerJsonUpTo } from './peer-body.js';
import { ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';

export const RELAY_HEADER = 'x-arena-relayed';
const AFTER_MS = 700, SPREAD_MS = 500;      // after the client's own posts have had their time, and not all seats at the same moment
const LOCK_AFTER_MS = 1500;                 // and a lock after the entry it needs
const CLOSE_MARGIN_MS = 300;                // an entry taken just before entry close goes at once: the seats' doors shut there
const WAIT_MS = 4000, TRIES = 3, AGAIN_MS = 2000, KEPT = 2048;
// AN ORDER'S LOCKS LEAVE ONLY AFTER ITS CLOSE (kanban #6087): this long after it, so a seat whose clock is behind cannot take one as in time
const ORDER_LOCK_AFTER_MS = 30_000, SLICE_MS = 5000;   // a long wait looks at the round's clock again every SLICE_MS
// AND IN A CALM LINE (kanban #6087): thousands of orders close together and each pass asks every peer. So many at a time, their starts spread
// over this long; an order that found a peer short comes back once, this much later
const ORDER_PASSES = 8, ORDER_SPREAD_MS = 60_000, ORDER_AGAIN_MS = 120_000;
const VIEW_WAIT_MS = 3000;                  // a dead peer may not hold a seat's close for longer than this
const LOCK_LATER = new Set([404, 408, 409, 425, 429]);   // a lock answered so, or 5xx, may be taken at a later try (409's reason can pass, kanban #7860)
// AND NO PEER'S ANSWER IS READ PAST A CAP (kanban #1870, #1901; #1550/#1685's rule for every peer pull): membersKnown asks every peer's GET /api/round-result on
// every finality pass, and a bare r.json() let one seat stream 96 MiB in 420 ms into each seat that asked, pass after pass. A round's result lists each
// entry in a few hundred bytes: 1 MiB is far past any round and far short of a flood. A lock answer is a few hundred bytes.
export const VIEW_MAX_BYTES = 1024 * 1024;
export const LOCKS_MAX_BYTES = 64 * 1024;

// AND THE DOOR DECIDES NOTHING ABOUT WHO IS IN THE ROUND (kanban #1071, §17). A seat's door is its own: the backup rule, and every other refusal, says whether this
// seat takes a new entry now. Handing an entry on cannot help a door that refused it, so before a head-to-head seat signs anything it looks at the entries its peers
// hold (GET /api/round-result, which every build serves; a hint and nothing more):
//   an entry too many seats lack    `slots - needed` seats may lack an entry and it can still reach the threshold; one seat more and it never can. It is no member:
//                                   ENTRY_VOID where it is held. This changes no outcome a quorum could have reached: such an entry can gather no threshold.
//   an entry this seat lacks        waits until the threshold of peers hold it (their views, kanban #2096: waiting only for signed results was a wait-for
//                                   cycle between seats short of different entries) or signed results naming it, each checked (verify.js signersNaming). Then it is in, whatever this
//                                   seat's door said: the entry, its handout, its locks and the winner's address come from the peers, past the door, and every one
//                                   of them is checked as a client's copy is: the bytes to the id, the shares to the stake point, the locks with the federation, the
//                                   address and each item by their signatures. This seat then signs what the others signed.
//   nothing else in sight           too few seats answered to rule out an entry: this seat waits too. It never decides the round alone.
// Until the wait ends this seat signs nothing for the round. A wait that runs out at the result window leaves it silent, which a round survives.

/** ONE LOOK AT A ROUND'S MEMBERS. Answers { wait: why | null, took: [hex], voided: [hex], view } */
// AN ENTRY THE ROUND'S CERTIFIED LOCK SET NAMES IS A MEMBER (kanban #4130, audit #4086): the views are unsigned, so two colluding seats that left
// the winner out of GET /api/round-result, plus one seat naturally short of him, made every honest seat record him ENTRY_VOID 'below-threshold'
// and sign the loser VOID. A threshold of seats signed that his stake was seen before the close: such an entry is never voided on views, and a
// seat short of it pulls it from the peers that hold it (each copy checked as at the door). `certified` is that set (hex), or null.
export async function lookAtMembers({ roundId, roundHex, peers, slots, needed, players, held, viewOf, take, voidEntry, certified = null }) {
  const views = await Promise.all(peers.map((base) => viewOf(base, roundHex).catch(() => null)));
  const answered = views.filter(Boolean);
  const room = slots - needed;                             // how many seats may lack an entry that can still reach the threshold
  const lacking = (e) => (held.has(e) ? 0 : 1) + answered.filter((v) => !v.has(e)).length;
  const seen = new Set(held);
  for (const v of answered) for (const e of v) seen.add(e);
  if (certified) for (const e of certified) seen.add(e);
  const voided = [], took = [], waits = [];
  let members = 0;
  for (const e of seen) {
    if (lacking(e) > room && !(certified && certified.has(e))) { if (held.has(e)) { await voidEntry(roundId, e); voided.push(e); } continue; }
    if (held.has(e)) { members++; continue; }
    const from = peers.filter((_, i) => views[i] && views[i].has(e));
    const got = await take(roundId, e, from, { certified: !!(certified && certified.has(e)) });
    // AND WITH THE CERTIFICATE STANDING, ONLY WHAT IT NAMES IS WAITED FOR (kanban #6703): the round's sides are cut from the certified set alone
    // (lock-set.js certifiedSeats), so an entry outside it changes nothing this seat signs. It is still taken where it can be; where it cannot (its
    // handout does not open for this seat), the seat signs without it.
    if (got.ok) { took.push(e); members++; } else if (!certified || certified.has(e)) waits.push(`${e.slice(0, 16)}: ${got.why}`);
  }
  // NOTHING IN SIGHT, AND SEATS ENOUGH SAID SO: an entry no seat that answered holds is lacked by all of them
  if (!waits.length && held.size && members < players && answered.length + 1 <= room) waits.push(`only ${answered.length + 1} of ${slots} seats answered`);
  return { wait: waits.length ? waits.join('; ') : null, took, voided, answered: answered.length };
}

/** A SEAT'S VIEW OF A ROUND: the entries it holds, as a Set of hex, or throws if it did not answer. */
export const seatView = (fetcher) => async (base, roundHex) => {
  const r = await fetcher(`${base}/api/round-result?round=${roundHex}`, { signal: AbortSignal.timeout(VIEW_WAIT_MS) });
  if (r.status === 404) { try { await r.body?.cancel(); } catch { /* gone */ } return new Set(); }   // it holds no such round, so it holds no entry of it
  if (!r.ok) { try { await r.body?.cancel(); } catch { /* gone */ } throw new Error(`${r.status}`); }
  const j = await peerJsonUpTo(r, VIEW_MAX_BYTES);       // kanban #1870, #1901: capped, not a bare r.json()
  return new Set((j.players || []).map((p) => String(p.entry)));
};

export function createEntryRelay({ peersOf, entryOf, entryProofOf = () => null, handoutOf, locksOf, fetcher = (...a) => globalThis.fetch(...a), log = console.log, nowMs = () => Date.now(),
  afterMs = AFTER_MS, spreadMs = SPREAD_MS, lockAfterMs = LOCK_AFTER_MS, againMs = AGAIN_MS, orderLockAfterMs = ORDER_LOCK_AFTER_MS,
  orderSpreadMs = ORDER_SPREAD_MS, orderAgainMs = ORDER_AGAIN_MS } = {}) {
  const entries = new Set(), lockPasses = new Set(), orders = new Set();
  const later = (ms, run) => { const t = setTimeout(() => { run().catch((e) => log(`[relay] ${e.message}`)); }, ms); if (t.unref) t.unref(); };
  const once = (set, k) => { if (set.has(k)) return false; if (set.size >= KEPT) set.delete(set.values().next().value); set.add(k); return true; };
  const ask = (url, init = {}) => fetcher(url, { ...init, signal: AbortSignal.timeout(WAIT_MS) });
  const post = (url, body, extra = {}) => ask(url, { method: 'POST', body, headers: { [RELAY_HEADER]: '1', ...extra } });
  // kanban #3824: an entry goes on with its entry proof, unchanged (header x-arena-entry-proof); an entry kept without one goes on as before
  const postEntryOn = (base, entryHex, entry) => { const p = entryProofOf(entryHex); return post(`${base}/entry`, entry, p ? { [ENTRY_PROOF_HEADER]: p } : {}); };
  const bases = (roundId) => peersOf(roundId).map((p) => String(p).replace(/(?<!\/)\/+$/, ''));

  // Runs `run` once the round's clock reads `atMs`
  const at = (atMs, run) => {
    const step = () => { const t = setTimeout(() => { if (nowMs() < atMs) step(); else run().catch((e) => log(`[relay] ${e.message}`)); }, Math.max(0, Math.min(atMs - nowMs(), SLICE_MS))); if (t.unref) t.unref(); };
    step();
  };

  // `orderCloseMs` set: an order's entry, which goes without its locks, tried TRIES times at a seat and never from the close on (kanban #6087)
  const handEntry = async (roundId, entryHex, orderCloseMs = null) => {
    const entry = entryOf(entryHex);
    if (!entry) return;
    const handout = handoutOf(entryHex);
    const once404 = async (base) => {
      try {
        const held = await ask(`${base}/entry?id=${entryHex}`);
        if (held.status !== 404) return held.status === 200 || orderCloseMs === null ? null : `${held.status}`;
        if (handout) await post(`${base}/handout`, handout);
        const took = await postEntryOn(base, entryHex, entry);
        return took.status === 201 ? 'took' : `${took.status}`;
      } catch (e) { return e.message; }
    };
    const said = await Promise.all(bases(roundId).map(async (base) => {
      if (orderCloseMs === null) return once404(base);
      let last = null;
      for (let i = 0; i < TRIES; i++) {
        if (i) await new Promise((r) => setTimeout(r, Math.max(50, Math.min(againMs, (orderCloseMs - nowMs()) / 3))));
        if (!(nowMs() < orderCloseMs)) break;
        last = await once404(base);
        if (last === null || last === 'took') break;
      }
      return last;
    }));
    const handed = said.filter((x) => x !== null);
    // AND ITS LOCKS WITH IT (kanban #1598): a head-to-head seat takes no lock new to it from the entry close on, so a lock waiting for its own
    // pass could come too late at a seat that only now took the entry; handLocks posts only what a seat lacks
    if (orderCloseMs === null && said.includes('took')) await handLocks(roundId, entryHex).catch((e) => log(`[relay] ${e.message}`));
    if (handed.length) log(`[relay] entry ${entryHex.slice(0, 16)}: ${handed.filter((x) => x === 'took').length} of ${handed.length} seats short of it took it`
      + `${handed.some((x) => x !== 'took') ? ` (${[...new Set(handed.filter((x) => x !== 'took'))].join(', ').slice(0, 80)})` : ''}`);
  };

  // Answers true when a seat was still short of a lock after the tries.
  // `order` (kanban #6087): an order's pass after its close. THE FEE LOCK GOES FIRST, and the stake only once the fee is there, not needed or
  // refused for good: a seat that signed the stake's return takes that entry's fee lock no more, so a return asked between the two stranded the fee.
  // `last`: the order's comeback - a fee lock still refused (409) at its last try is refused for good, and the stake goes without it
  const handLocks = async (roundId, entryHex, closeMs = null, { order = false, last = false } = {}) => {
    const held = locksOf(entryHex);
    if (!held.stake && !held.fee) return false;
    const peers = bases(roundId);
    if (order && !peers.length) return true;                  // just started, no address read yet: nobody was asked, so the order comes back
    let took = 0;
    const tries = closeMs === null || closeMs === undefined ? TRIES : TRIES + 5;
    // kanban #7860: a seat that missed a lock is sent it at a later try; each seat has its own tries, so a slow one holds no other back
    const left = await Promise.all(peers.map(async (base) => {
      const done = new Set();                                  // doors with nothing more to send here: taken, or not readable
      for (let i = 0; i < tries; i++) {
        // BEFORE A HEAD-TO-HEAD CLOSE THE NEXT TRY COMES SOONER (kanban #1760): the entry handed on in the same moment may not have landed yet, and the
        // seats' lock doors shut at the close
        const close = closeMs === null || closeMs === undefined ? NaN : Number(closeMs) - nowMs();
        if (i) await new Promise((r) => setTimeout(r, Number.isFinite(close) && close > 0 ? Math.max(50, Math.min(againMs, close / 3)) : againMs));
        // A SEAT STILL WITHOUT THE ENTRY answers 404 to a lock: asked again, the entry may be on its way
        try {
          const r = await ask(`${base}/order-locks?entry=${entryHex}`);
          if (r.status === 429 || r.status >= 500) continue;
          // capped (#1870, #1901; a refused read is no answer, #2327, #2343): it throws, and the seat is asked again
          const has = r.status === 200 ? await peerJsonUpTo(r, LOCKS_MAX_BYTES) : r.status === 404 ? {} : null;
          if (!has) { if (r.status === 200) continue; return false; }
          let short = false, handed = false;
          const pair = [['lock', has.stake, held.stake], ['fee-lock', has.fee, held.fee]];
          for (const [door, have, fields] of order ? pair.reverse() : pair) {
            if (have || !fields || done.has(door)) continue;
            if (order && door === 'lock' && held.fee && !has.fee && !done.has('fee-lock')) continue;   // the fee first: a later try
            try {
              let p = await post(`${base}/${door}?entry=${entryHex}`, JSON.stringify(fields));
              // A SEAT WITHOUT THE ENTRY IS HANDED IT, THEN THE LOCK AGAIN (kanban #2546): the entry's own hand-on runs once, and a seat that
              // was restarting just then answered every later lock pass 404 for good. This seat holds the entry: it goes first, as handEntry sends it
              if (p.status === 404 && !handed) {
                handed = true;
                const entry = entryOf(entryHex);
                if (entry) {
                  const handout = handoutOf(entryHex);
                  if (handout) await post(`${base}/handout`, handout).catch(() => null);
                  const e = await postEntryOn(base, entryHex, entry).catch(() => null);
                  if (e && (e.status === 201 || e.status === 200)) p = await post(`${base}/${door}?entry=${entryHex}`, JSON.stringify(fields));
                }
              }
              if (p.status === 201) { took++; done.add(door); } else if (last && door === 'fee-lock' && p.status === 409 && i === tries - 1) done.add(door); else if (LOCK_LATER.has(p.status) || p.status >= 500) short = true; else done.add(door);
            } catch { short = true; }                          // no answer: the other lock is still tried
          }
          if (!short) return false;
        } catch { /* no answer, or one that cannot be read: asked again */ }
      }
      return true;
    }));
    if (took) log(`[relay] entry ${entryHex.slice(0, 16)}: ${took} lock(s) handed on`);
    return left.includes(true);
  };

  const line = []; let going = 0;                             // the order passes waiting, and how many run (kanban #6087)
  const pump = () => {
    while (going < ORDER_PASSES && line.length) { going++; line.shift()().catch((e) => log(`[relay] ${e.message}`)).finally(() => { going--; pump(); }); }
  };
  const passInLine = (roundId, entryHex, last = false) => {
    line.push(async () => {
      if (!await handLocks(roundId, entryHex, null, { order: true, last })) return;
      if (last) orders.delete(entryHex);                      // still short: a lock posted here again starts a new pass
      else later(orderAgainMs, async () => passInLine(roundId, entryHex, true));
    });
    pump();
  };

  return {
    /** A client's copy of an entry was taken here. `closeMs`: the round's entry close. */
    entryTaken(roundId, entryHex, closeMs) {
      if (!once(entries, entryHex)) return;
      const left = Number(closeMs) - nowMs() - CLOSE_MARGIN_MS;
      later(Math.max(0, Math.min(afterMs + Math.random() * spreadMs, Number.isFinite(left) ? left : Infinity)), () => handEntry(roundId, entryHex));
    },
    /** An order's locks were verified here (kanban #6087). Its entry goes to the seats that lack it before `closeMs`; its locks leave this seat only
     *  orderLockAfterMs after it or later (passInLine), so a cancel or a "not placed" is never overtaken. A restart of this seat drops both. */
    orderTaken(roundId, entryHex, closeMs) {
      if (!once(orders, entryHex)) return;
      const close = Number(closeMs), left = close - nowMs() - CLOSE_MARGIN_MS;
      if (close > nowMs()) later(Math.max(0, Math.min(afterMs + Math.random() * spreadMs, left)), () => handEntry(roundId, entryHex, close));
      at(close + orderLockAfterMs + Math.random() * orderSpreadMs, async () => passInLine(roundId, entryHex));
    },
    /** A client's copy of a lock was verified here. Both of an entry's locks go in one pass. `closeMs` (optional): the round's entry close -
     *  a head-to-head seat takes no lock new to it from the close on (kanban #1598), so a lock taken just before it goes at once, as an entry does. */
    lockTaken(roundId, entryHex, closeMs = null) {
      if (!once(lockPasses, entryHex)) return;
      const left = closeMs === null || closeMs === undefined ? Infinity : Number(closeMs) - nowMs() - CLOSE_MARGIN_MS;
      later(Math.max(0, Math.min(lockAfterMs + Math.random() * spreadMs, Number.isFinite(left) ? left : Infinity)),
        async () => { lockPasses.delete(entryHex); await handLocks(roundId, entryHex, closeMs); });   // retries sooner before the close (kanban #1760)
    },
  };
}
