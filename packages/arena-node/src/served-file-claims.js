// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIMS A SEAT HOLDS AGAINST A SLASHED HOSTER, ALIKE AT EVERY SEAT (kanban #6149, #6156; model spec/tla/slash-claims). One claim per ticket, the
// better of two by slashClaimOrder. Every claim a seat keeps it passes on, whoever sent it, so a claim or a better one reaches every seat and the
// passing on ends by itself. A holder asked to sign takes the asker's claims and requires of its own only what it has held for SLASH_CLAIM_SETTLE_MS:
// requiring the newest would let a seat stop every payout, by showing a holder one more claim just before each signing.
import { slashClaimOrder } from '../../arena-protocol/src/served-file.js';

/** The same two minutes a stamp may run ahead of a clock: far longer than a pass-on takes. */
export const SLASH_CLAIM_SETTLE_MS = 120000;
/** A changed claim is passed on at once, then at most once in this gap, with what is held by then. */
export const SLASH_CLAIM_PASS_GAP_MS = 1000;
/**
 * The most claims one payout spend pays: about 43 kvB of spend, under the 100 kvB bitcoind relays; what is owed past it is paid by the next
 * batch. Its signing request carries at most twice that and one, about 4 MB of claims of seven signatures, under the 8 MiB a door reads.
 */
export const SLASH_CLAIMS_PER_SPEND = 1000;
/**
 * THE CLOSING PAYOUT WAITS THIS LONG PAST THE WINDOW'S END BY THE HOLDER'S OWN CLOCK: after it no batch follows, so every claim a seat took before the
 * end must be held by then: the settle window, and the two minutes the taking seat's clock may run behind.
 */
export const SLASH_CLOSE_WAIT_MS = SLASH_CLAIM_SETTLE_MS + 120000;

const versionOf = (c) => ({ atMs: c.atMs, payTo: c.payTo, sig: c.sig });
/** A kept claim as POST /slash-claim and a signing request carry it. */
const wireOf = (c) => ({ id: c.ticket.id, ticket: c.raw.ticket, sigs: c.raw.sigs, payTo: c.payTo, sig: c.sig, stamp: c.stamp });

export function createSlashClaimBook({ db, peers, settleMs = SLASH_CLAIM_SETTLE_MS, gapMs = SLASH_CLAIM_PASS_GAP_MS, now = Date.now, fetchFn = fetch }) {
  // ticket id -> the versions this run kept, oldest first. A ticket without an entry has been held since before the run.
  const history = new Map();
  const passing = new Map();   // ticket id -> { sentMs, timer }
  let stopped = false;
  const held = (proofHex, id) => {
    const row = db.prepare('SELECT proof_id, body FROM served_file_claims WHERE ticket_id = ?').get(id);
    return row && row.proof_id === proofHex ? JSON.parse(row.body) : null;
  };

  function send(proofHex, id) {
    const c = stopped ? null : held(proofHex, id);
    if (!c || !c.stamp) return;
    const body = JSON.stringify({ slash: proofHex, ...wireOf(c) });
    for (const p of peers()) fetchFn(`${p.base}/slash-claim`, { method: 'POST', body, signal: AbortSignal.timeout(15000) }).catch(() => {});
  }
  function passOn(proofHex, id) {
    const last = passing.get(id);
    if (last && last.timer) return;   // the send that waits reads what is held when it goes
    const wait = last ? last.sentMs + gapMs - now() : 0;
    const go = () => { passing.set(id, { sentMs: now(), timer: null }); send(proofHex, id); };
    if (wait <= 0) { go(); return; }
    const timer = setTimeout(go, wait);
    if (timer.unref) timer.unref();
    passing.set(id, { sentMs: last.sentMs, timer });
  }

  function note(id, claim) {
    const h = history.get(id) || [];
    const last = h[h.length - 1], v = { ...versionOf(claim), seenMs: now() };
    // versions closer than a quarter of the window share one entry, so a stream of them stays a short list
    if (last && v.seenMs - last.seenMs < settleMs / 4) h[h.length - 1] = { ...v, seenMs: last.seenMs };
    else h.push(v);
    while (h.length > 1 && v.seenMs - h[1].seenMs >= settleMs) h.shift();
    history.set(id, h);
  }
  /** The best version held a full window: null while the ticket is new here. */
  const settled = (c) => {
    const h = history.get(c.ticket.id);
    return h ? h.findLast((v) => now() - v.seenMs >= settleMs) || null : versionOf(c);
  };

  /** Keeps a verified claim if its ticket is new here, or it beats the one held for this slash, and passes it on. `claim.ticket.id` the ticket id. */
  function take(proofHex, claim) {
    const id = claim.ticket.id, body = JSON.stringify(claim);
    if (Number(db.prepare('INSERT OR IGNORE INTO served_file_claims (ticket_id, proof_id, body, at_ms) VALUES (?, ?, ?, ?)').run(id, proofHex, body, claim.atMs).changes) > 0) {
      history.set(id, [{ ...versionOf(claim), seenMs: now() }]);
      passOn(proofHex, id);
      return { fresh: true };
    }
    const was = held(proofHex, id);
    if (!was || slashClaimOrder(claim, was) >= 0) return { fresh: false };
    if (!history.has(id)) history.set(id, [{ ...versionOf(was), seenMs: 0 }]);
    db.prepare('UPDATE served_file_claims SET at_ms = ?, body = ? WHERE ticket_id = ?').run(claim.atMs, body, id);
    note(id, claim);
    passOn(proofHex, id);
    return { fresh: false };
  }

  /** The version of a ticket's claim this seat has verified and still remembers, at that time and payTo: { atMs, payTo, sig } or null. */
  function known(proofHex, id, atMs, payTo) {
    const c = held(proofHex, id);
    return (c && [versionOf(c), ...(history.get(id) || [])].find((v) => v.atMs === atMs && v.payTo === payTo)) || null;
  }

  /**
   * The claims of a slash. `asked` null: this seat's own, as held. A holder's (ticket id -> the asker's verified version): the asker's version of
   * each, unless a settled one beats it, and every settled claim the asker left out.
   */
  function claims(proofHex, asked = null) {
    const all = db.prepare('SELECT body FROM served_file_claims WHERE proof_id = ? ORDER BY at_ms, ticket_id').all(proofHex).map((r) => JSON.parse(r.body));
    if (!asked) return all;
    return all.flatMap((c) => {
      const a = asked.get(c.ticket.id), s = settled(c);
      const pick = a && (!s || slashClaimOrder(a, s) <= 0) ? a : s;
      return pick ? [{ ...c, atMs: pick.atMs, payTo: pick.payTo, sig: pick.sig }] : [];
    });
  }

  /** The held claim that `claim` ({ payTo, sig, stamp }) is, word for word, or null. */
  function same(proofHex, id, claim) {
    const c = held(proofHex, id);
    return c && c.stamp && c.payTo === claim.payTo && c.sig === claim.sig && c.stamp.seat === claim.stamp.seat && c.stamp.atMs === claim.stamp.atMs && c.stamp.sig === claim.stamp.sig ? c : null;
  }

  const wire = (proofHex, ids) => [...new Set(ids)].map((id) => held(proofHex, id)).filter((c) => c && c.stamp).map(wireOf);

  /**
   * Why a holder does not sign the asker's list, or null where its claims say nothing. `restsOn` the holder's, `asked` and `why` takeAskedClaims'.
   * What the asker's list left out or has worse is passed on, so the asker builds with it next time, unless it went out within the settle window: a
   * door anyone may ask sends no more than that.
   */
  function refusal(proofHex, restsOn, { asked, why }) {
    if (why) return `a claim of your list does not stand here: ${why}`;
    const ids = restsOn.filter((c) => { const a = asked.get(c.id); return !a || slashClaimOrder({ atMs: c.stamp.atMs, payTo: c.payTo }, a) < 0; }).map((c) => c.id);
    for (const id of ids) if (!(now() - passing.get(id)?.sentMs < settleMs)) passOn(proofHex, id);
    return ids.length ? `this seat holds a claim your list leaves out or has worse (ticket ${ids[0].slice(0, 16)}), passed on` : null;
  }

  const stop = () => { stopped = true; for (const p of passing.values()) if (p.timer) clearTimeout(p.timer); };
  return { take, known, same, claims, wire, refusal, stop };
}
