// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POST /pocket-ticket (kanban #4895, spec ruling 14792 point 2; a rule of protocol 42, POCKET_VERSION - owner 2026-12-16). The player's wallet
// frame - code from the login page's own origin, never the node's - asks each seat of the round before it funds the node page's pocket:
//   { ticket: { hoster, round, player, claimKey, amountMsat, expiryMs, issuedMs }, playerSig: BIP-340 by the player (the entry's round key) over the
//   ticket id } - issuedMs the time the frame asks at, signed only within 2 minutes of this seat's clock (spec ruling #5226 comment 15743)
// A seat signs only for a paid round of 42+ it sits on whose entry is open, for at most the round's stake and fees, while the unexpired tickets
// it knows for that hoster (every round; signed here or heard from other census seats, spec ruling #5239 B) plus this one are at most the
// hoster's bond in the round's census - the bond a SERVED_FOREIGN_FILE
// slash (#4894) takes whole. The same ticket asked again (same id) is signed again and counted once; any other ticket counts on its own, also
// one of the same player and round (a ticket once signed can be funded, so it counts until it expires). A hoster this seat holds a slashable
// SERVED_FOREIGN_FILE proof against gets no ticket (spec 14838 point 4). The hoster's own seat signing counts for nothing at the frame
// (pocket.js pocketTicketStands). Below 42 the door signs nothing: the page keeps today's hand-over.
import { schnorr } from './schnorr.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract, roundId as roundIdOf } from '../../arena-protocol/src/contracts.js';
import { POCKET_VERSION, runsPocketRule } from '../../arena-protocol/src/constants.js';
import { pocketTicketFromJson, pocketTicketToJson, pocketTicketId, pocketTicketDecision, pocketHeardStands } from '../../arena-protocol/src/pocket.js';

/**
 * `round` the seat's Round (get, pubkey, now, takePocketTicket), `censusFor(roundId)` { ok, entries: [{ pubkey, bondSats }] }, `sign(digest)` the
 * seat key, `barred(hosterHex)` true when this seat holds a slashable SERVED_FOREIGN_FILE proof against that node.
 */
export function pocketTicketAsk(o, { round, censusFor, sign, barred = () => false }) {
  let t; try { t = pocketTicketFromJson(o && o.ticket); } catch (e) { return { status: 400, body: { ok: false, why: `POST /pocket-ticket { ticket: { hoster, round, player, claimKey, amountMsat, expiryMs, issuedMs }, playerSig }: ${e.message}` } }; }
  const id = pocketTicketId(t);
  let signedByPlayer = false;
  try { signedByPlayer = /^[0-9a-f]{128}$/.test(String(o.playerSig || '')) && schnorr.verify(fromHex(String(o.playerSig)), id, t.player); } catch { signedByPlayer = false; }
  if (!signedByPlayer) return { status: 400, body: { ok: false, why: 'playerSig: the player\'s BIP-340 signature over the ticket id' } };
  const row = round.get(t.round);
  if (!row) return { status: 404, body: { ok: false, why: 'this seat holds no such round' } };
  let contract; try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return { status: 409, body: { ok: false, why: 'that round\'s contract does not read here' } }; }
  if (!runsPocketRule(contract.protocolVersion)) return { status: 409, body: { ok: false, belowVersion: true, why: `pocket tickets are a rule of protocol ${POCKET_VERSION}; that round runs ${contract.protocolVersion}` } };
  const me = toHex(round.pubkey);
  if (!(contract.nodes || []).some((k) => toHex(k) === me)) return { status: 409, body: { ok: false, why: 'this seat does not sit on that round' } };
  const hosterHex = toHex(t.hoster);
  let isBarred = false; try { isBarred = barred(hosterHex) === true; } catch { isBarred = false; }
  if (isBarred) return { status: 409, body: { ok: false, full: true, why: 'this host is barred by a SERVED_FOREIGN_FILE proof: choose another' } };
  // no ticket beside a lock of that player he did not sign for (kanban #6149): he could play with the one and claim the other
  if (round.lockedUnsigned(t.round, t.player)) return { status: 409, body: { ok: false, why: 'a stake under that round key is locked in this round already, without your wallet\'s signature' } };
  const census = censusFor(t.round);
  if (!census || !census.ok) return { status: 503, body: { ok: false, why: `that round's census cannot be read here yet: ${(census && census.why) || 'none'}` } };
  const hosterBondMsat = census.entries.filter((e) => toHex(e.pubkey) === hosterHex).reduce((a, e) => a + BigInt(e.bondSats || 0n), 0n) * 1000n;
  const d = round.takePocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, claimKey: t.claimKey, id, amountMsat: t.amountMsat, expiryMs: t.expiryMs, issuedMs: t.issuedMs, playerSig: fromHex(String(o.playerSig)) },
    (open, more = {}) => pocketTicketDecision({ ticket: t, contract, hosterBondMsat, open, nowMs: round.now(), ...more }));
  // `held`: this seat's own ticket of that round key, so the frame asks again with the issue time the seats signed (kanban #5247)
  if (!d.ok) return { status: 409, body: { ok: false, full: !!d.full, why: d.why, ...(d.held ? { held: d.held } : {}), ...(d.issueOff ? { issueOff: true, seatMs: round.now() } : {}) } };
  const sig = toHex(sign(id));
  // ONE GLOBAL CAP (spec ruling #5239 B): a ticket new here is told to every census seat once ({ ticket, seat, sig }, POST /pocket-ticket-heard),
  // so the seats of other committees count it against the same hoster's bond; a retry of the same ticket is not told again
  // the gossip carries the round contract: the receiver checks the ticket against its round, seat, amount and expiry (kanban #5247)
  return { status: 200, body: { ok: true, ticket: pocketTicketToJson(t), id: toHex(id), seat: me, sig },
    gossip: d.fresh ? { ticket: pocketTicketToJson(t), seat: me, sig, playerSig: String(o.playerSig), contract: toHex(new Uint8Array(row.contract)) } : null };
}

/**
 * POST /pocket-ticket-heard (spec ruling #5239 B): another census seat tells this one a pocket ticket it signed - { ticket, seat, sig }. Kept when
 * the seat is a census key other than the hoster, its signature stands over the ticket id, and the ticket runs (pocket.js pocketHeardStands);
 * counted against the hoster's bond once POCKET_HEARD_SEATS seats told it. `isCensusKey(hex)`, `verify(sig, msg, key)`. { status, body }.
 */
export function pocketTicketHeard(o, { round, isCensusKey, verify = (sg, m, k) => schnorr.verify(sg, m, k) }) {
  // THE ROUND CONTRACT TRAVELS WITH THE GOSSIP (review of #5227 finding 4, kanban #5247): decoded here, its id must be the ticket's round
  let contract = null, contractRoundId = null;
  if (o && typeof o.contract === 'string' && /^([0-9a-f]{2}){1,65536}$/.test(o.contract)) {
    try { contract = decodeRoundContract(fromHex(o.contract)); contractRoundId = roundIdOf(contract); } catch { contract = null; contractRoundId = null; }
  }
  const j = pocketHeardStands(o, { nowMs: round.now(), isCensusKey, verify, contract, contractRoundId });
  if (!j.ok) return { status: j.status, body: { ok: false, why: j.why } };
  const t = j.ticket;
  // the player's own signature over the ticket (kanban #6149): with it this seat holds his entry to it, whoever told it (round.js pocketTicketNames)
  let playerSig = null;
  try { const s = fromHex(String(o.playerSig || '')); playerSig = s.length === 64 && verify(s, j.id, t.player) ? s : null; } catch { playerSig = null; }
  const kept = round.hearPocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, id: j.id, amountMsat: t.amountMsat, expiryMs: t.expiryMs, seat: j.seat, playerSig });
  if (kept.full) return { status: 429, body: { ok: false, why: 'that seat has told this seat as many running pocket tickets as it keeps from one seat' } };
  return { status: 200, body: { ok: true, id: toHex(j.id), seats: kept.seats, fresh: kept.fresh } };
}

/**
 * GET /pocket-tickets?claim=<x-only key hex> (kanban #4895, #4894 spec 14810 point 7'): the tickets this seat signed that name the claim key,
 * each signed again by this seat - so the login page assembles a threshold of signatures for a claim from the seats alone, without the frame's
 * own (partitioned) storage. A ticket says nothing a hoster does not already know; the claim key alone can claim it. { status, body }.
 */
export function pocketTicketsOfClaim(claimHex, { round, sign }) {
  if (!/^[0-9a-f]{64}$/.test(String(claimHex || ''))) return { status: 400, body: { ok: false, why: 'GET /pocket-tickets?claim=<the claim key, 64 hex>' } };
  const me = toHex(round.pubkey);
  const rows = round.pocketTicketsByClaim(fromHex(String(claimHex)));
  return { status: 200, body: { ok: true, seat: me, tickets: rows.map((t) => ({ ticket: pocketTicketToJson(t), id: toHex(t.id), seat: me, sig: toHex(sign(t.id)), signedMs: t.signedMs })) } };
}

/**
 * THE CALLER AN ADDRESS STANDS FOR (review of #5227 finding 5, kanban #5247): an IPv4 address itself (also IPv4-mapped IPv6), an IPv6 address its
 * /64 - one end site gets a whole /64, so each address of it is the same caller. '' for what does not read.
 */
export function rateCallerOf(address) {
  let a = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (v4) return v4[1];
  if (!a.includes(':')) return a;
  const [head, tail = null] = a.split('::');
  const hs = head ? head.split(':') : [], ts = tail === null ? [] : (tail ? tail.split(':') : []);
  if (ts.length && ts[ts.length - 1].includes('.')) return a;   // an embedded IPv4 tail other than ::ffff: - kept whole
  const groups = tail === null ? hs : [...hs, ...Array(Math.max(0, 8 - hs.length - ts.length)).fill('0'), ...ts];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return a;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The most callers the door's rate limit keeps (least recently seen dropped first). */
export const POCKET_RATE_CALLERS_MAX = 10_000;

/**
 * THE DOOR'S RATE LIMIT (spec ruling #5227 point 4: a seat setting, the cheap first defence): at most `perMinute` asks a minute per caller
 * (default 60; 0 or "off" = no limit) - an IPv4 address, or an IPv6 /64 (rateCallerOf). A loopback address is a caller like any other, with the
 * same finite budget (cross-family review nit 5, kanban #5247): server.js passes the caller behind this seat's own proxy (reach-check.js
 * askerAddress: the right-most hop the local proxy appended), so only a local caller - or a proxy that names no caller - is counted as
 * loopback, and it can no longer ask without end. { allow(address) -> boolean }. The map is a least-recently-used list of at most POCKET_RATE_CALLERS_MAX callers
 * and no ask walks it: each ask touches its own caller's entry (at most `perMinute` times) and drops at most one old caller (kanban #5247).
 * full(address) -> boolean: its minute is used up; counts nothing.
 */
export function pocketTicketRateLimit(setting, { now = () => Date.now(), most = POCKET_RATE_CALLERS_MAX } = {}) {
  const raw = setting === undefined || setting === null || setting === '' ? '60' : String(setting).trim().toLowerCase();
  const per = raw === 'off' ? 0 : Math.max(0, Math.floor(Number(raw)) || 0);
  const seen = new Map();
  return {
    perMinute: per,
    get size() { return seen.size; },
    allow(address) {
      if (per === 0) return true;
      const a = rateCallerOf(String(address || ''));
      const t = now(), was = seen.get(a);
      const fresh = was ? was.filter((x) => t - x < 60_000) : [];
      seen.delete(a);   // to the end: the most recently seen
      if (fresh.length >= per) { seen.set(a, fresh); return false; }
      fresh.push(t); seen.set(a, fresh);
      while (seen.size > most) seen.delete(seen.keys().next().value);
      return true;
    },
    full(address) {
      const t = now();
      return per !== 0 && (seen.get(rateCallerOf(String(address || ''))) || []).filter((x) => t - x < 60_000).length >= per;
    },
  };
}
