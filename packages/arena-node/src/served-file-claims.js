// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIMS A SEAT HOLDS AGAINST A SLASHED HOSTER, ALIKE AT EVERY SEAT (kanban #6149, #6156; models spec/tla/slash-claims, slash-locked). One claim
// per ticket, the better of two by slashClaimOrder, with the largest statement of what its player locked (pocket-locked.js). Every claim a seat keeps
// it passes on, whoever sent it, so a claim or a better one reaches every seat and the passing on ends by itself. A holder asked to sign takes the
// asker's claims and requires of its own only what it has held for SLASH_CLAIM_SETTLE_MS: requiring the newest would let a seat stop every payout, by
// showing a holder one more claim just before each signing.
import { slashClaimOrder } from '../../arena-protocol/src/served-file.js';

/** The same two minutes a stamp may run ahead of a clock: far longer than a pass-on takes. */
export const SLASH_CLAIM_SETTLE_MS = 120000;
/** A changed claim is passed on at once, then at most once in this gap, with what is held by then. */
export const SLASH_CLAIM_PASS_GAP_MS = 1000;
/**
 * The most claims one payout spend pays: about 43 kvB of spend, under the 100 kvB bitcoind relays; what is owed past it is paid by the next
 * batch. Its signing request carries at most twice that and one, under the 8 MiB a door reads.
 */
export const SLASH_CLAIMS_PER_SPEND = 1000;
/**
 * THE CLOSING PAYOUT WAITS THIS LONG PAST THE WINDOW'S END BY THE HOLDER'S OWN CLOCK: after it no batch follows, so every claim a seat took before the
 * end must be held by then: the settle window, and the two minutes the taking seat's clock may run behind.
 */
export const SLASH_CLOSE_WAIT_MS = SLASH_CLAIM_SETTLE_MS + 120000;

/** What a claim's statement names, in msat as a string, or null: it waits for one. */
const lockedOf = (c) => c.locked?.amountMsat ?? null;
const more = (a, b) => a !== null && (b === null || BigInt(a) > BigInt(b));
const versionOf = (c) => ({ atMs: c.atMs, payTo: c.payTo, sig: c.sig, lockedMsat: lockedOf(c) });
/** A kept claim as POST /slash-claim and a signing request carry it. */
const wireOf = (c) => ({ id: c.ticket.id, ticket: c.raw.ticket, sigs: c.raw.sigs, payTo: c.payTo, sig: c.sig, stamp: c.stamp, ...(c.locked && { locked: c.locked }) });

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
    if (!c || !c.stamp || c.void) return;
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

  /**
   * Keeps a verified claim if its ticket is new here, or it beats the one held for this slash, and passes it on. `claim.ticket.id` the ticket id,
   * `claim.locked` its statement or null: the larger of two is kept, whichever claim brought it.
   */
  function take(proofHex, claim) {
    const id = claim.ticket.id, body = JSON.stringify(claim);
    if (Number(db.prepare('INSERT OR IGNORE INTO served_file_claims (ticket_id, proof_id, body, at_ms) VALUES (?, ?, ?, ?)').run(id, proofHex, body, claim.atMs).changes) > 0) {
      history.set(id, [{ ...versionOf(claim), seenMs: now() }]);
      passOn(proofHex, id);
      return { fresh: true };
    }
    const was = held(proofHex, id);
    if (!was) return { fresh: false };
    const better = was.void || slashClaimOrder(claim, was) < 0, stated = more(lockedOf(claim), lockedOf(was));
    if (!better && !stated) return { fresh: false };
    if (was.void) history.delete(id);
    else if (!history.has(id)) history.set(id, [{ ...versionOf(was), seenMs: 0 }]);
    const next = { ...(better ? claim : was), locked: (stated ? claim : was).locked };
    write(id, next);
    note(id, next);
    passOn(proofHex, id);
    return { fresh: false };
  }
  const write = (id, claim) => db.prepare('UPDATE served_file_claims SET at_ms = ?, body = ? WHERE ticket_id = ?').run(claim.atMs, JSON.stringify(claim), id);

  /**
   * THE CLAIMS OF A SLASH JUDGED AGAIN when its marker moved to another block, so another census (kanban #6149). `stands(claim)`: its stamp is by a
   * seat of the census `id`. One whose stamp is not is stamped again by this seat (`restamp(claim)` -> { atMs, stamp }, or null where this seat is
   * none of that census); until some seat has, it is void: in no list, and any claim that stands takes its place.
   */
  function rejudge(proofHex, id, { stands, restamp }) {
    for (const c of rowsOf(proofHex)) {
      if (c.census === id) continue;
      const ok = stands(c), again = ok ? null : restamp(c), ticket = c.ticket.id;
      write(ticket, { ...c, ...again, census: id, void: !ok && !again });
      if (ok) continue;
      history.delete(ticket);
      if (again) { note(ticket, { ...c, ...again }); passOn(proofHex, ticket); }
    }
  }
  const rowsOf = (proofHex) => db.prepare('SELECT body FROM served_file_claims WHERE proof_id = ? ORDER BY at_ms, ticket_id').all(proofHex).map((r) => JSON.parse(r.body));

  /** The version of a ticket's claim this seat has verified and still remembers, at that time, payTo and statement: { atMs, payTo, sig, lockedMsat } or null. */
  function known(proofHex, id, { atMs, payTo, lockedMsat }) {
    const c = held(proofHex, id), all = c && !c.void ? [versionOf(c), ...(history.get(id) || [])] : [];
    const v = all.find((x) => x.atMs === atMs && x.payTo === payTo);
    return v && (lockedMsat === null || all.some((x) => x.lockedMsat === lockedMsat)) ? { ...v, lockedMsat } : null;
  }

  /**
   * The claims of a slash, `lockedMsat` what each one's statement names or null. `asked` null: this seat's own, as held. A holder's (ticket id -> the
   * asker's verified version): the asker's version of each, unless a settled one beats it, and every settled claim the asker left out; the larger
   * statement of the two.
   */
  function claims(proofHex, asked = null) {
    const all = rowsOf(proofHex).filter((c) => !c.void);
    if (!asked) return all.map((c) => ({ ...c, lockedMsat: lockedOf(c) }));
    return all.flatMap((c) => {
      const a = asked.get(c.ticket.id), s = settled(c);
      const pick = a && (!s || slashClaimOrder(a, s) <= 0) ? a : s;
      const said = [a?.lockedMsat ?? null, s?.lockedMsat ?? null];
      return pick ? [{ ...c, atMs: pick.atMs, payTo: pick.payTo, sig: pick.sig, lockedMsat: more(said[0], said[1]) ? said[0] : said[1] }] : [];
    });
  }

  /** The held claim that `claim` ({ payTo, sig, stamp, locked }) is, word for word and with no larger statement, or null. */
  function same(proofHex, id, claim) {
    const c = held(proofHex, id);
    const said = claim.locked ? String(claim.locked.amountMsat) : null;
    if (said !== null && (!/^\d{1,19}$/.test(said) || (c && more(said, lockedOf(c))))) return null;
    return c && c.stamp && !c.void && c.payTo === claim.payTo && c.sig === claim.sig && c.stamp.seat === claim.stamp.seat && c.stamp.atMs === claim.stamp.atMs && c.stamp.sig === claim.stamp.sig ? c : null;
  }

  const wire = (proofHex, ids) => [...new Set(ids)].map((id) => held(proofHex, id)).filter((c) => c && c.stamp).map(wireOf);

  /**
   * Why a holder does not sign the asker's list, or null where its claims say nothing. `restsOn` the holder's, `asked` and `why` takeAskedClaims'.
   * What the asker's list left out or has worse is passed on, so the asker builds with it next time, unless it went out within the settle window: a
   * door anyone may ask sends no more than that.
   */
  function refusal(proofHex, restsOn, { asked, why }) {
    if (why) return `a claim of your list does not stand here: ${why}`;
    const ids = restsOn.filter((c) => { const a = asked.get(c.id); return !a || slashClaimOrder({ atMs: c.stamp.atMs, payTo: c.payTo }, a) < 0 || more(lockedOf(c), a.lockedMsat); }).map((c) => c.id);
    for (const id of ids) if (!(now() - passing.get(id)?.sentMs < settleMs)) passOn(proofHex, id);
    return ids.length ? `this seat holds a claim your list leaves out or has worse (ticket ${ids[0].slice(0, 16)}), passed on` : null;
  }

  const stop = () => { stopped = true; for (const p of passing.values()) if (p.timer) clearTimeout(p.timer); };
  return { take, known, same, claims, held, rejudge, wire, refusal, stop };
}
