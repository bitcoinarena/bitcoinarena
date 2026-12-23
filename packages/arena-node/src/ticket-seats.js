// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHOSE SIGNATURES COUNT ON A POCKET TICKET AND ON A STATEMENT OF WHAT WAS LOCKED (kanban #6149; model spec/tla/slash-locked). Nothing in a round says
// which seating is its own: its id hashes the series and the index, never `nodes`, and a table is seated again by a check-in, so a round can be seated by
// its table's first certificate or by any check-in up to its own index, whichever stood when its entries came. The signatures say it: an honest seat
// signs only for a round it sits on. So a ticket, and a statement, stands where a threshold of ONE seating signed it, and every seating the draw bears
// counts: the draw's first seats, and each one a certificate shows. A claim brings the certificate it stands under, so every holder judges the same
// bytes; which certificate a seat was handed first, or by whom, decides nothing.
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { seriesRound } from '../../arena-protocol/src/series.js';
import { tableAnchorOf } from '../../arena-protocol/src/known-game.js';
import { slotsForRole } from '../../arena-protocol/src/sortition.js';
import { decodeSeatingCertificate, encodeSeatingCertificate, verifySeating, seatingListsPresent } from '../../arena-protocol/src/seating.js';
import { pocketThreshold, pocketTicketId, pocketTicketStands, pocketLockedStands, pocketLockedDigest } from '../../arena-protocol/src/pocket.js';

/** The largest certificate a claim carries, in bytes, without its bond presigs: two of them fit the 64 KiB of the claim door. */
export const CLAIM_CERT_BYTES = 12288;
/** How long a seat's answer about a round's seating is kept before it is asked again, for how many rounds, and how long one that did not answer in time is asked nothing. */
const HANDED_MS = 60000, HANDED_ROUNDS = 256, SILENT_MS = 30000;
/** Two signatures a seat at most and 32 in all, so no claim holds the loop with signatures that do not count. */
const SIGS_READ = 32;

const hexOf = (k) => (typeof k === 'string' ? k.toLowerCase() : toHex(k));

/**
 * `committeeFor(roundId, contract)` the round's settlement draw { ok, drawn, committee }, `templateOf(contract)` the series held here that the round is
 * of, or null, `ownSeating(anchorId, roundId)` { cert, index } the certificate this seat holds for the round, or null, `ask(base, anchorId, roundId)`
 * the same of another seat, or null, `reseatsOf(anchorId)` the seatings [keys] this seat drew for a table whose key could not form (early-reseat-seat.js):
 * every seat that writes the table draws the same ones off the chain, and no certificate shows them.
 */
export function createTicketSeats({ committeeFor, templateOf, ownSeating = () => null, reseatsOf = () => [], ask, verify, now = Date.now }) {
  const verified = new Map();   // hash of (certificate, index, draw) -> its seating
  const silent = new Map();     // seat hex -> when it last did not answer in time
  const handed = new Map();     // round id hex -> seat hex -> { atMs, seating }: a seat replaces only its own answer
  const keep = (map, key, value, most) => { if (!map.has(key) && map.size >= most) map.delete(map.keys().next().value); map.set(key, value); return value; };

  const drawnFor = (rid, contract) => {
    const draw = committeeFor(rid, contract);
    return draw && draw.ok ? (draw.drawn || draw.committee).map((e) => e.pubkey || e) : null;
  };

  /**
   * The seating a certificate shows for that round, checked as the round's own seats check it: every seated node drawn here and signing it. A table's
   * certificate is of its first round or of a later one up to this round, which the series held here derives. { nodes, seating: { cert, index } } or null.
   */
  function certified(contract, rid, handedCert) {
    try {
      const index = handedCert.index ?? 0, c = decodeSeatingCertificate(fromHex(String(handedCert.cert))), certRid = toHex(c.roundId);
      let of = contract;
      if (certRid !== toHex(rid)) {
        const template = tableAnchorOf(contract) && templateOf(contract);
        if (!template || !Number.isSafeInteger(index) || index < 0 || index > contract.roundIndex) return null;
        of = seriesRound(template, index);
        if (toHex(roundIdOf(of)) !== certRid) return null;
      }
      const { presigs: _presigs, ...rest } = c, bytes = encodeSeatingCertificate(rest);
      const drawn = drawnFor(c.roundId, of);
      if (!drawn || bytes.length > CLAIM_CERT_BYTES) return null;
      const cert = toHex(bytes), key = toHex(sha256(new TextEncoder().encode(`${cert}:${index}:${drawn.map(hexOf).join()}`)));
      if (verified.has(key)) return verified.get(key);
      const v = verifySeating(bytes, { roundId: c.roundId, role: 'settlement', drawn, slots: slotsForRole(of, 'settlement'), verify, listsPresent: seatingListsPresent(of) });
      return v.ok ? keep(verified, key, { nodes: v.seating.seated, seating: { cert, index } }, 1024) : null;
    } catch { return null; }
  }

  /**
   * The seatings known here for a round, those another holder can check first: the draw's first seats, this seat's own certificate, the ones `brought`
   * with the claim, the table's early reseats, what other seats handed over, and last `named`, the nodes this seat's own row names.
   */
  function seatingsOf(contract, rid, { named = null, brought = [] } = {}) {
    const drawn = drawnFor(rid, contract), table = tableAnchorOf(contract), anchorId = table ? table.anchorId : rid;
    return [drawn && { nodes: drawn.slice(0, slotsForRole(contract, 'settlement')) },
      ...[ownSeating(anchorId, rid), ...brought.slice(0, 2)].map((x) => x && certified(contract, rid, x)),
      ...(table ? reseatsOf(anchorId) : []).map((nodes) => ({ nodes })),
      ...[...(handed.get(toHex(rid)) || new Map()).values()].map((h) => h.seating),
      named && named.length && { nodes: named, unshown: true }].filter(Boolean)
      .map((s) => ({ ...s, need: pocketThreshold({ nodes: s.nodes }) }));
  }

  /** One check a signature, however many seatings read it. */
  const checkedOnce = () => {
    const good = new Map();
    return (sig, digest, key) => {
      const k = `${toHex(sig)}:${toHex(digest)}:${toHex(key)}`;
      if (!good.has(k)) good.set(k, verify(sig, digest, key) === true);
      return good.get(k);
    };
  };
  const readable = (list, members) => {
    const times = new Map();
    return (Array.isArray(list) ? list : []).filter((s) => { const k = String(s?.seat || '').toLowerCase(), n = times.get(k) || 0; times.set(k, n + 1); return members.has(k) && n < 2; }).slice(0, SIGS_READ);
  };

  /** Which of the seatings bears the ticket, with the signatures that count, and which the statement; null for each that none bears. */
  function judge(seatings, { ticket, sigs, stated, about }, once) {
    const some = readable(sigs, new Set(seatings.flatMap((s) => s.nodes.map(hexOf))));
    let bears = null, says = null;
    for (const s of seatings) {
      const counted = [];
      const of = (sig, digest, key) => { const ok = once(sig, digest, key); if (ok) counted.push({ seat: hexOf(key), sig: toHex(sig) }); return ok; };
      if (!bears && pocketTicketStands(ticket, some, { seats: s.nodes, need: s.need, verify: of }).ok) bears = { ...s, counted };
      if (!says && stated) {
        const st = pocketLockedStands(stated, { ...about, seats: s.nodes, need: s.need, verify: once });
        if (st.ok) says = { amountMsat: st.amountMsat, sigs: st.sigs, ...(s.seating && { seating: s.seating }), ...(s.unshown && { unshown: true }) };
      }
    }
    return { bears, says };
  }

  /** The drawn seats, never the hoster, whose signature on the ticket or the statement stands: only they are asked anything about the round. */
  function signersOf(drawn, { ticket, sigs, stated, about }, once) {
    const digests = [[sigs, pocketTicketId(ticket)]];
    if (stated && /^\d{1,19}$/.test(String(stated.amountMsat))) digests.push([stated.sigs, pocketLockedDigest({ ...about, amountMsat: stated.amountMsat })]);
    const members = new Set(drawn.map(hexOf)), signed = new Set();
    members.delete(hexOf(about.hoster));
    for (const [list, digest] of digests)
      for (const s of readable(list, members)) {
        const seat = String(s.seat).toLowerCase();
        try { if (!signed.has(seat) && once(fromHex(String(s.sig)), digest, fromHex(seat))) signed.add(seat); } catch { /* no signature */ }
      }
    return [...signed];
  }

  /** Asks those seats for the round's seating, all at once, each at most once a minute; a seat's answer replaces only its own. */
  async function fetchSeatings(contract, rid, seats, bases) {
    const ridHex = toHex(rid), table = tableAnchorOf(contract);
    const had = handed.get(ridHex) || keep(handed, ridHex, new Map(), HANDED_ROUNDS);
    await Promise.all(seats.filter((seat) => bases.get(seat) && !(now() - silent.get(seat) < SILENT_MS) && !(now() - had.get(seat)?.atMs < HANDED_MS)).map(async (seat) => {
      had.set(seat, { atMs: now(), seating: had.get(seat)?.seating ?? null });
      const got = await ask(bases.get(seat), table ? table.anchorId : rid, rid).catch((e) => { if (e?.name === 'TimeoutError') keep(silent, seat, now(), 4096); return null; });
      const seating = got && certified(contract, rid, got);
      if (seating) had.set(seat, { atMs: now(), seating });
    }));
  }

  /**
   * The seating that bears a ticket, the statement that stands beside it, and every seating known of the round: { bears: { nodes, need, seating?, counted },
   * says: { amountMsat, sigs, seating? } or null, seatings } or null. What this seat cannot judge, or could not show to another holder, it asks the
   * round's signers for; `every` asks them in any case. `o` { ticket, sigs, stated, about: { networkId, round, player, hoster }, named, brought, bases() }
   */
  async function stands(contract, rid, o, { every = false } = {}) {
    const once = checkedOnce();
    let seatings = seatingsOf(contract, rid, o), got = judge(seatings, o, once);
    if (every || !got.bears || got.bears.unshown || (o.stated && (!got.says || got.says.unshown))) {
      await fetchSeatings(contract, rid, signersOf(drawnFor(rid, contract) || [], o, once), o.bases());
      seatings = seatingsOf(contract, rid, o); got = judge(seatings, o, once);
    }
    if (!got.bears) return null;
    const { unshown: _unshown, ...says } = got.says || {};
    return { bears: got.bears, says: got.says && says, seatings };
  }

  return { stands };
}
