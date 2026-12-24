// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE CLAIMS A SEAT HOLDS AGAINST A SLASHED HOSTER, ALIKE AT EVERY SEAT (kanban #6149, #6156; models spec/tla/slash-claims, slash-locked). One claim
// per ticket, the better of two by slashClaimOrder, with the largest statement of what its player locked (pocket-locked.js). Every claim a seat keeps
// it passes on, whoever sent it, so a claim or a better one reaches every seat and the passing on ends by itself. A holder asked to sign takes the
// asker's claims and requires of its own only what it has held for SLASH_CLAIM_SETTLE_MS: requiring the newest would let a seat stop every payout, by
// showing a holder one more claim just before each signing.
// A CLAIM SOME HONEST HOLDERS CANNOT JUDGE stops no other (claim-words.js, model spec/tla/slash-disputed): a claim carries `words` once holders with
// enough shares to sign the payout have said it stands, and then every seat takes it. Where they were asked and did not, it is `alone`: named, in no
// list, and required of nobody, until they do.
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

/** The most claims a refusal hands back, and the most it names that the holder cannot judge. */
export const CLAIMS_IN_REFUSAL = 16;
/**
 * WHILE A CLAIM IS ALONE THE CLOSING PAYOUT WAITS A DAY, ONCE FOR THE SLASH (spec ruling 19779 point 1): this many blocks after the claims window closed,
 * however many claims are alone and whenever they came to be. Then they are left out for good. No batch follows it, and honest holders can be down for
 * an hour.
 */
export const SLASH_ALONE_CLOSE_BLOCKS = 144;
/**
 * Has that day passed at `height`? Counted by the chain's median time, as the window is: the block that many below has one at or after the window's end
 * `endMs`, so every seat says the same at one height. `timeAt(height)` in ms; a block that cannot be read: no. Without a chain it is a day by the clock.
 */
export async function aloneDayPassed({ endMs, height, timeAt, now = Date.now }) {
  if (typeof timeAt !== 'function') return now() >= endMs + SLASH_ALONE_CLOSE_BLOCKS * 600e3;
  try { return Number(await timeAt(height - SLASH_ALONE_CLOSE_BLOCKS)) >= endMs; } catch { return false; }
}
/**
 * WHY A LIST THAT CLOSES A SLASH IS NOT BUILT OR SIGNED YET, or null: `closing` the server's { endMs, alone } of a list past the window, else none. By
 * this seat's own clock too, as the chain's time may run ahead.
 */
export async function closingWait(closing, { height, timeAt, now }) {
  if (!closing) return null;
  const opensMs = closing.endMs + SLASH_CLOSE_WAIT_MS;
  if (now() < opensMs) return `the closing payout waits until ${new Date(opensMs).toISOString()} by this seat's clock`;
  return !closing.alone || await aloneDayPassed({ endMs: closing.endMs, height, timeAt, now }) ? null
    : `the closing payout waits for a claim too few holders can judge, until ${SLASH_ALONE_CLOSE_BLOCKS} blocks after the claims window closed`;
}

/** A claim alone is asked for again after a minute, then twice as long each time up to an hour. */
const aloneAgainMs = ({ tries }) => Math.min(3600e3, 60e3 * 2 ** tries);

/** What a claim's statement names, in msat as a string, or null: it waits for one. */
const lockedOf = (c) => c.locked?.amountMsat ?? null;
const more = (a, b) => a !== null && (b === null || BigInt(a) > BigInt(b));
const versionOf = (c) => ({ atMs: c.atMs, payTo: c.payTo, sig: c.sig, lockedMsat: lockedOf(c) });
/**
 * The most bytes of seating certificates and holders' words one signing request carries: with the claims themselves it stays under the 8 MiB a door
 * reads. A claim past it goes without; a holder has it from when it was passed on, or asks the seats that signed it (ticket-seats.js).
 */
const CERTS_PER_REQUEST = 1536 * 1024;
/** How long judging the claims again holds the loop before it gives it back. */
const REJUDGE_SLICE_MS = 20;

/**
 * A kept claim as POST /slash-claim and a signing request carry it, with the certificates of the seatings its ticket and its statement stand under: the
 * statement's only where it is another one. With the holders' words nobody needs a certificate.
 */
const wireOf = (c) => {
  const { seating, ...said } = c.locked || {};
  if (c.words) return { id: c.ticket.id, ticket: c.raw.ticket, sigs: c.raw.sigs, payTo: c.payTo, sig: c.sig, stamp: c.stamp, locked: said, words: c.words };
  return { id: c.ticket.id, ticket: c.raw.ticket, sigs: c.raw.sigs, ...(c.raw.seating && { seating: c.raw.seating }), payTo: c.payTo, sig: c.sig, stamp: c.stamp,
    ...(c.locked && { locked: { ...said, ...(seating && seating.cert !== c.raw.seating?.cert && { seating }) } }) };
};
const WORD_BYTES = 230;
const certBytes = (w) => (w.seating?.cert.length || 0) + (w.locked?.seating?.cert.length || 0) + (w.words?.length || 0) * WORD_BYTES;
const withoutCerts = ({ seating: _seating, words: _words, ...w }) => { if (!w.locked) return w; const { seating: _of, ...locked } = w.locked; return { ...w, locked }; };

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
   * `claim.locked` its statement or null: the larger of two is kept, whichever claim brought it, and a certificate or the holders' words the one held
   * lacks. A larger statement leaves the words over the smaller one behind. `claim.byWords`: this seat could not judge it and took it on those words;
   * its own judgement replaces that.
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
    const shown = !!claim.raw?.seating && !was.raw?.seating, alike = lockedOf(claim) === lockedOf(was);
    const borne = alike && !!claim.words && !was.words, judged = (alike || stated) && !!was.byWords && !claim.byWords;
    if (!better && !stated && !shown && !borne && !judged) return { fresh: false };
    if (was.void) history.delete(id);
    else if (!history.has(id)) history.set(id, [{ ...versionOf(was), seenMs: 0 }]);
    const words = stated ? claim.words : was.words || (alike ? claim.words : undefined);
    const next = { ...(better ? claim : was), locked: (stated || judged ? claim : was).locked, raw: (better && claim.raw?.seating) || shown || judged ? claim.raw : was.raw,
      words, alone: words || stated ? undefined : was.alone, byWords: (stated ? claim.byWords : !judged && was.byWords) || undefined };
    write(id, next);
    note(id, next);
    if (better || stated || shown || borne) passOn(proofHex, id);
    return { fresh: false };
  }
  const write = (id, claim) => db.prepare('UPDATE served_file_claims SET at_ms = ?, body = ? WHERE ticket_id = ?').run(claim.atMs, JSON.stringify(claim), id);

  /**
   * THE CLAIMS OF A SLASH JUDGED AGAIN when its marker moved to another block, so another census (kanban #6149). `stands(claim)`: its stamp is by a
   * seat of the census `id`. One whose stamp is not is stamped again by this seat (`restamp(claim)` -> { atMs, stamp }, or null where this seat is
   * none of that census); until some seat has, it is void: in no list, and any claim that stands takes its place. The loop is given back every
   * REJUDGE_SLICE_MS; `wanted()` false ends it: a newer census is judging.
   */
  async function rejudge(proofHex, id, { stands, restamp, wanted = () => true }) {
    const tickets = db.prepare('SELECT ticket_id FROM served_file_claims WHERE proof_id = ? ORDER BY at_ms, ticket_id').all(proofHex).map((r) => r.ticket_id);
    let since = now();
    for (const ticket of tickets) {
      if (now() - since > REJUDGE_SLICE_MS) { await new Promise((r) => setImmediate(r)); since = now(); }
      // read here, not before the wait: a claim taken meanwhile is another one, judged by the census it came under
      const c = wanted() ? held(proofHex, ticket) : null;
      if (!c || c.census === id) continue;
      const ok = stands(c), again = ok ? null : restamp(c);
      write(ticket, { ...c, ...again, census: id, void: !ok && !again });
      if (ok) continue;
      history.delete(ticket);
      if (again) { note(ticket, { ...c, ...again }); passOn(proofHex, ticket); }
    }
  }
  const rowsOf = (proofHex) => db.prepare('SELECT body FROM served_file_claims WHERE proof_id = ? ORDER BY at_ms, ticket_id').all(proofHex).map((r) => JSON.parse(r.body));

  /**
   * What the holders said to a held claim at that statement: `words` that decide it, or null, and it is alone. -> false where another
   * claim or statement is held by now.
   */
  function borne(proofHex, id, lockedMsat, words) {
    const c = held(proofHex, id);
    if (!c || c.void || lockedOf(c) !== lockedMsat) return false;
    if (c.words) return !!words;
    const { alone, ...rest } = c;
    write(id, words ? { ...rest, words } : { ...rest, alone: { atMs: now(), tries: (alone?.tries ?? -1) + 1 } });
    if (words) passOn(proofHex, id);
    return true;
  }
  /** The claims alone whose holders are to be asked again now. */
  const aloneDue = (proofHex) => rowsOf(proofHex).filter((c) => c.alone && !c.void && now() - c.alone.atMs >= aloneAgainMs(c.alone));
  /** A claim passed on again, unless it went out within the settle window: a door anyone may ask sends no more than that. */
  const tellAgain = (proofHex, id) => { if (!(now() - passing.get(id)?.sentMs < settleMs)) passOn(proofHex, id); };

  /** The version of a ticket's claim this seat has verified and still remembers, at that time, payTo and statement: { atMs, payTo, sig, lockedMsat } or null. */
  function known(proofHex, id, { atMs, payTo, lockedMsat }) {
    const c = held(proofHex, id), all = c && !c.void ? [versionOf(c), ...(history.get(id) || [])] : [];
    const v = all.find((x) => x.atMs === atMs && x.payTo === payTo);
    return v && (lockedMsat === null || all.some((x) => x.lockedMsat === lockedMsat)) ? { ...v, lockedMsat } : null;
  }

  /**
   * The claims of a slash, `lockedMsat` what each one's statement names or null. `asked` null: this seat's own, as held. A holder's (ticket id -> the
   * asker's verified version): the asker's version of each, unless a settled one beats it, and every settled claim the asker left out; the larger
   * statement of the two. `apart`: a claim alone, which goes in no list unless the asker's has it; its own larger statement is not required either.
   */
  function claims(proofHex, asked = null) {
    const all = rowsOf(proofHex).filter((c) => !c.void);
    if (!asked) return all.map((c) => ({ ...c, lockedMsat: lockedOf(c), apart: !!c.alone }));
    return all.flatMap((c) => {
      const a = asked.get(c.ticket.id), s = settled(c);
      const pick = a && (!s || slashClaimOrder(a, s) <= 0) ? a : s;
      const said = [a?.lockedMsat ?? null, a && c.alone ? null : s?.lockedMsat ?? null];
      return pick ? [{ ...c, apart: !a && !!c.alone, atMs: pick.atMs, payTo: pick.payTo, sig: pick.sig, lockedMsat: more(said[0], said[1]) ? said[0] : said[1] }] : [];
    });
  }

  /**
   * The held claim that `claim` ({ payTo, sig, stamp, locked, seating, words }) is, word for word, with no larger statement and no certificate or
   * holders' words this seat lacks, or null.
   */
  function same(proofHex, id, claim) {
    const c = held(proofHex, id);
    const said = claim.locked ? String(claim.locked.amountMsat) : null;
    if (said !== null && (!/^\d{1,19}$/.test(said) || (c && more(said, lockedOf(c))))) return null;
    if ((claim.seating && !c?.raw.seating && !c?.words) || (claim.words && !c?.words)) return null;
    return c && c.stamp && !c.void && c.payTo === claim.payTo && c.sig === claim.sig && c.stamp.seat === claim.stamp.seat && c.stamp.atMs === claim.stamp.atMs && c.stamp.sig === claim.stamp.sig ? c : null;
  }

  const wire = (proofHex, ids) => {
    let certs = 0;
    return [...new Set(ids)].map((id) => held(proofHex, id)).filter((c) => c && c.stamp).map(wireOf)
      .map((w) => (certs + certBytes(w) > CERTS_PER_REQUEST ? withoutCerts(w) : ((certs += certBytes(w)), w)));
  };

  /** The held claims a holder's list rests on that the asker's leaves out or has worse; of one alone only an earlier or lower version. */
  const beyond = (proofHex, restsOn, asked) => restsOn.map((c) => held(proofHex, c.id)).filter((c) => {
    if (!c || c.void) return false;
    const a = asked.get(c.ticket.id);
    return a ? slashClaimOrder(c, a) < 0 || (!c.alone && more(lockedOf(c), a.lockedMsat)) : !c.alone;
  });
  /**
   * The claims a holder may insist on only with the holders' words, and has not asked for them yet: at most CLAIMS_IN_REFUSAL, and none where it holds
   * one it can hand back already. One alone was asked for and is asked for again by its own time (`aloneDue`), so a check that asks and builds again
   * takes a claim off this list each time, and ends.
   */
  function unborne(proofHex, restsOn, asked) {
    const all = beyond(proofHex, restsOn, asked), lacks = all.filter((c) => !c.words && !c.alone && (!asked.has(c.ticket.id) || more(lockedOf(c), asked.get(c.ticket.id).lockedMsat)));
    return lacks.length < all.length ? [] : lacks.slice(0, CLAIMS_IN_REFUSAL);
  }

  /**
   * Why a holder does not sign the asker's list: { why, claims, unjudged }, or null where its claims say nothing. `restsOn` the holder's, `asked`, `why`,
   * `ticket` and `unjudged` (the claims that do not stand here) takeAskedClaims'. `claims` are the ones the asker has worse or not at all, at most
   * CLAIMS_IN_REFUSAL: it takes them from the answer itself and builds with them next time. They are told again to every seat too.
   */
  function refusal(proofHex, restsOn, { asked, why, ticket = null, unjudged = [] }) {
    const ids = why ? [ticket].filter(Boolean) : beyond(proofHex, restsOn, asked).map((c) => c.ticket.id);
    for (const id of ids) tellAgain(proofHex, id);
    const claims = wire(proofHex, ids.slice(0, CLAIMS_IN_REFUSAL));
    if (why) return { why: `a claim of your list does not stand here: ${why}`, claims, unjudged };
    return ids.length ? { why: `this seat holds a claim your list leaves out or has worse (ticket ${ids[0].slice(0, 16)})`, claims } : null;
  }

  const stop = () => { stopped = true; for (const p of passing.values()) if (p.timer) clearTimeout(p.timer); };
  return { take, known, same, claims, held, rejudge, wire, refusal, borne, unborne, aloneDue, tellAgain, wireOf, stop };
}
