// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POST /pocket-ticket (kanban #4895, spec ruling 14792 point 2, a rule of version 40). The player's wallet frame - code from the login page's own
// origin, never the node's - asks each seat of the round before it funds the node page's pocket:
//   { ticket: { hoster, round, player, amountMsat, expiryMs }, playerSig: BIP-340 by the player over the ticket id }
// A seat signs only for a paid round of 40+ it sits on whose entry is open, for at most the round's stake and fees, while the unexpired tickets
// it signed for that hoster (every round) plus this one are at most the hoster's bond in the round's census - the bond a SERVED_FOREIGN_FILE
// slash (#4894) takes whole. The player's own earlier ticket of the same round with the same hoster is replaced, not added. The hoster's own
// seat signing counts for nothing at the frame (pocket.js pocketTicketStands).
import { schnorr } from '@noble/curves/secp256k1.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { decodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { pocketTicketFromJson, pocketTicketToJson, pocketTicketId, pocketTicketDecision } from '../../arena-protocol/src/pocket.js';

/** `round` the seat's Round (get, pubkey, now, takePocketTicket), `censusFor(roundId)` { ok, entries: [{ pubkey, bondSats }] }, `sign(digest)` the seat key. */
export function pocketTicketAsk(o, { round, censusFor, sign }) {
  let t; try { t = pocketTicketFromJson(o && o.ticket); } catch (e) { return { status: 400, body: { ok: false, why: `POST /pocket-ticket { ticket: { hoster, round, player, amountMsat, expiryMs }, playerSig }: ${e.message}` } }; }
  const id = pocketTicketId(t);
  let signedByPlayer = false;
  try { signedByPlayer = /^[0-9a-f]{128}$/.test(String(o.playerSig || '')) && schnorr.verify(fromHex(String(o.playerSig)), id, t.player); } catch { signedByPlayer = false; }
  if (!signedByPlayer) return { status: 400, body: { ok: false, why: 'playerSig: the player\'s BIP-340 signature over the ticket id' } };
  const row = round.get(t.round);
  if (!row) return { status: 404, body: { ok: false, why: 'this seat holds no such round' } };
  let contract; try { contract = decodeRoundContract(new Uint8Array(row.contract)); } catch { return { status: 409, body: { ok: false, why: 'that round\'s contract does not read here' } }; }
  if (!(Number(contract.protocolVersion) >= TWO_ZERO_VERSION)) return { status: 409, body: { ok: false, why: `pocket tickets are a rule of version ${TWO_ZERO_VERSION}; that round runs ${contract.protocolVersion}` } };
  const me = toHex(round.pubkey);
  if (!(contract.nodes || []).some((k) => toHex(k) === me)) return { status: 409, body: { ok: false, why: 'this seat does not sit on that round' } };
  const census = censusFor(t.round);
  if (!census || !census.ok) return { status: 503, body: { ok: false, why: `that round's census cannot be read here yet: ${(census && census.why) || 'none'}` } };
  const hosterHex = toHex(t.hoster), ridHex = toHex(t.round), playerHex = toHex(t.player);
  const hosterBondMsat = census.entries.filter((e) => toHex(e.pubkey) === hosterHex).reduce((a, e) => a + BigInt(e.bondSats || 0n), 0n) * 1000n;
  const d = round.takePocketTicket({ hoster: t.hoster, roundId: t.round, player: t.player, id, amountMsat: t.amountMsat, expiryMs: t.expiryMs },
    (open) => pocketTicketDecision({ ticket: t, contract, hosterBondMsat, open: open.filter((x) => !(x.round === ridHex && x.player === playerHex)), nowMs: round.now() }));
  if (!d.ok) return { status: 409, body: { ok: false, full: !!d.full, why: d.why } };
  return { status: 200, body: { ok: true, ticket: pocketTicketToJson(t), id: toHex(id), seat: me, sig: toHex(sign(id)) } };
}
