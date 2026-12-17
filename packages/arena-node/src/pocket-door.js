// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POST /pocket-ticket (kanban #4895, spec ruling 14792 point 2; a rule of protocol 42, POCKET_VERSION - owner 2026-12-16). The player's wallet
// frame - code from the login page's own origin, never the node's - asks each seat of the round before it funds the node page's pocket:
//   { ticket: { hoster, round, player, claimKey, amountMsat, expiryMs }, playerSig: BIP-340 by the player (the entry's round key) over the ticket id }
// A seat signs only for a paid round of 42+ it sits on whose entry is open, for at most the round's stake and fees, while the unexpired tickets
// it knows for that hoster (every round; signed here or heard from other census seats, spec ruling #5239 B) plus this one are at most the
// hoster's bond in the round's census - the bond a SERVED_FOREIGN_FILE
// slash (#4894) takes whole. The same ticket asked again (same id) is signed again and counted once; any other ticket counts on its own, also
// one of the same player and round (a ticket once signed can be funded, so it counts until it expires). A hoster this seat holds a slashable
// SERVED_FOREIGN_FILE proof against gets no ticket (spec 14838 point 4). The hoster's own seat signing counts for nothing at the frame
// (pocket.js pocketTicketStands). Below 42 the door signs nothing: the page keeps today's hand-over.
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { POCKET_VERSION, runsPocketRule } from '../../arena-protocol/src/constants.js';
import { pocketTicketFromJson, pocketTicketToJson, pocketTicketId, pocketTicketDecision, pocketHeardStands } from '../../arena-protocol/src/pocket.js';

/**
 * `round` the seat's Round (get, pubkey, now, takePocketTicket), `censusFor(roundId)` { ok, entries: [{ pubkey, bondSats }] }, `sign(digest)` the
 * seat key, `barred(hosterHex)` true when this seat holds a slashable SERVED_FOREIGN_FILE proof against that node.
 */
export function pocketTicketAsk(o, { round, censusFor, sign, barred = () => false }) {
  let t; try { t = pocketTicketFromJson(o && o.ticket); } catch (e) { return { status: 400, body: { ok: false, why: `POST /pocket-ticket { ticket: { hoster, round, player, claimKey, amountMsat, expiryMs }, playerSig }: ${e.message}` } }; }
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
  const census = censusFor(t.round);
  if (!census || !census.ok) return { status: 503, body: { ok: false, why: `that round's census cannot be read here yet: ${(census && census.why) || 'none'}` } };
  const hosterBondMsat = census.entries.filter((e) => toHex(e.pubkey) === hosterHex).reduce((a, e) => a + BigInt(e.bondSats || 0n), 0n) * 1000n;
  const d = round.takePocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, claimKey: t.claimKey, id, amountMsat: t.amountMsat, expiryMs: t.expiryMs },
    (open, more = {}) => pocketTicketDecision({ ticket: t, contract, hosterBondMsat, open, nowMs: round.now(), ...more }));
  if (!d.ok) return { status: 409, body: { ok: false, full: !!d.full, why: d.why } };
  const sig = toHex(sign(id));
  // ONE GLOBAL CAP (spec ruling #5239 B): a ticket new here is told to every census seat once ({ ticket, seat, sig }, POST /pocket-ticket-heard),
  // so the seats of other committees count it against the same hoster's bond; a retry of the same ticket is not told again
  return { status: 200, body: { ok: true, ticket: pocketTicketToJson(t), id: toHex(id), seat: me, sig },
    gossip: d.fresh ? { ticket: pocketTicketToJson(t), seat: me, sig } : null };
}

/**
 * POST /pocket-ticket-heard (spec ruling #5239 B): another census seat tells this one a pocket ticket it signed - { ticket, seat, sig }. Kept when
 * the seat is a census key other than the hoster, its signature stands over the ticket id, and the ticket runs (pocket.js pocketHeardStands);
 * counted against the hoster's bond once POCKET_HEARD_SEATS seats told it. `isCensusKey(hex)`, `verify(sig, msg, key)`. { status, body }.
 */
export function pocketTicketHeard(o, { round, isCensusKey, verify = (sg, m, k) => schnorr.verify(sg, m, k) }) {
  const j = pocketHeardStands(o, { nowMs: round.now(), isCensusKey, verify });
  if (!j.ok) return { status: j.status, body: { ok: false, why: j.why } };
  const t = j.ticket;
  const kept = round.hearPocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, id: j.id, amountMsat: t.amountMsat, expiryMs: t.expiryMs, seat: j.seat });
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
 * THE DOOR'S RATE LIMIT (spec ruling #5227 point 4: a seat setting, the cheap first defence): at most `perMinute` asks a minute per caller
 * address (default 60; 0 or "off" = no limit). Loopback callers are not limited (a seat behind its own proxy sees every caller there).
 * { allow(address) -> boolean }. The map keeps at most 10,000 addresses; a full map drops the stale ones.
 */
export function pocketTicketRateLimit(setting, { now = () => Date.now() } = {}) {
  const raw = setting === undefined || setting === null || setting === '' ? '60' : String(setting).trim().toLowerCase();
  const per = raw === 'off' ? 0 : Math.max(0, Math.floor(Number(raw)) || 0);
  const seen = new Map();
  return {
    perMinute: per,
    allow(address) {
      if (per === 0) return true;
      const a = String(address || '');
      if (a === '127.0.0.1' || a === '::1' || a.startsWith('127.')) return true;
      const t = now(), fresh = (seen.get(a) || []).filter((x) => t - x < 60_000);
      if (fresh.length >= per) { seen.set(a, fresh); return false; }
      fresh.push(t); seen.set(a, fresh);
      if (seen.size > 10_000) for (const [k, v] of seen) if (!v.some((x) => t - x < 60_000)) seen.delete(k);
      return true;
    },
  };
}
