// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE LOGIN PAGE CLAIMS ITS STAKES BACK BY ITSELF (kanban #4894 spec 14810 point 3 and 14814 point 7', kanban #4895 protocol 42). When a node
// that hosted the player's pockets is slashed for SERVED_FOREIGN_FILE, its whole bond pays back the affected players' open pockets. The login
// page - never the node's page - does it:
//   1. it reads the slashes the seats hold (GET /served-file-proofs: every proof with `slashed` true names a slashed node);
//   2. for each slashed node it makes its own claim key for that node (pocket.js pocketClaimSecret: one per seed and hoster) and asks the seats
//      for the tickets that name it (GET /pocket-tickets?claim=) - each seat signs its own again, so a threshold is assembled from the seats
//      alone, whatever the frame's partitioned storage still holds;
//   3. it posts one claim per ticket (POST /slash-claim): the signature of the ticket's player key - the claim key (ruling 16257/16263 on
//      #5092): the entry's round key the wallet frame made from this seed, never held by the node page - over (slash id, payout script); the payout script is a
//      P2TR output of a key of the seed (pocketPayoutScript). One claim per ticket - a seat answers 200 for a claim it already holds.
// Below protocol 42 no seat signs a ticket, so there is nothing to claim and nothing is sent.
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { playerSecretFor, identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { pocketClaimSecret, pocketPayoutSecret, pocketPayoutScript, pocketTicketFromJson, pocketTicketId, pocketTicketStands } from '../../arena-protocol/src/pocket.js';
import { slashClaimDigest } from '../../arena-protocol/src/served-file.js';

const HEX64 = /^[0-9a-f]{64}$/;
const getJson = async (fetcher, url, ms) => {
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const t = setTimeout(() => ctl && ctl.abort(), ms);
  try { const r = await fetcher(url, ctl ? { signal: ctl.signal } : {}); return r && r.status === 200 ? await r.json() : null; } catch { return null; } finally { clearTimeout(t); }
};

/**
 * `seed` the player's seed (32 bytes); `curve` { pointX, signSchnorr, verify }; `seats` [{ base, pubkey hex }] census seats to ask (never the
 * slashed node alone); `need(roundHex)` the threshold of a ticket's round (default: a majority of the seats that answered for it is not enough -
 * the caller names it; 5 for a 7-seat round). -> { slashes, claims: [{ node, slash, ticket, status, why }] }.
 */
export async function claimPocketsAfterSlash({ seed, curve, seats, fetcher = fetch, need = () => 5, ms = 8000 }) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('claims are made by the login page\'s own seed');
  const bases = (seats || []).filter((s) => s && s.base);
  // 1. the slashes: a proof any seat holds with slashed true (each seat judged it itself, version 42 in force)
  const slashes = new Map();   // node hex -> Set of proof ids
  await Promise.all(bases.map(async (s) => {
    const j = await getJson(fetcher, `${s.base}/served-file-proofs`, ms);
    for (const p of (j && Array.isArray(j.proofs) ? j.proofs : [])) {
      if (!p || p.slashed !== true || !HEX64.test(String(p.node)) || !HEX64.test(String(p.proof))) continue;
      if (!slashes.has(p.node)) slashes.set(p.node, new Set());
      slashes.get(p.node).add(p.proof);
    }
  }));
  const claims = [];
  if (!slashes.size) return { slashes: 0, claims };
  const payoutKey = curve.pointX(pocketPayoutSecret(seed)), payTo = toHex(pocketPayoutScript(payoutKey));
  for (const [node, proofs] of slashes) {
    const secret = pocketClaimSecret(seed, fromHex(node)), claimHex = toHex(curve.pointX(secret));
    // 2. this player's tickets at that node, each with every seat's signature
    const byId = new Map();
    await Promise.all(bases.filter((s) => String(s.pubkey || '').toLowerCase() !== node).map(async (s) => {
      const j = await getJson(fetcher, `${s.base}/pocket-tickets?claim=${claimHex}`, ms);
      for (const t of (j && Array.isArray(j.tickets) ? j.tickets : [])) {
        let tk; try { tk = pocketTicketFromJson(t.ticket); } catch { continue; }
        if (toHex(tk.hoster) !== node || toHex(tk.claimKey) !== claimHex) continue;
        const id = toHex(pocketTicketId(tk));
        if (!byId.has(id)) byId.set(id, { ticket: tk, json: t.ticket, sigs: [] });
        if (HEX64.test(String(t.seat)) && /^[0-9a-f]{128}$/.test(String(t.sig))) byId.get(id).sigs.push({ seat: String(t.seat), sig: String(t.sig) });
      }
    }));
    // 3. one claim per ticket and slash, to every seat asked (the seats gossip it too)
    for (const [id, t] of byId) {
      const seatsOfTicket = t.sigs.map((x) => x.seat);
      const st = pocketTicketStands(t.ticket, t.sigs, { seats: seatsOfTicket, need: need(toHex(t.ticket.round)), verify: curve.verify });
      if (!st.ok) { claims.push({ node, ticket: id, status: null, why: st.why }); continue; }
      // THE CLAIM KEY IS THE TICKET'S PLAYER KEY (ruling 16257/16263 on kanban #5092): the entry's round key the wallet frame made from this seed
      // (playerSecretFor, the order found by its public key); the ticket's claimKey field only finds the tickets here, it signs nothing
      let player = null;
      for (let o = 0; o < 256 && !player; o++) { const sk = playerSecretFor(seed, t.ticket.round, o); if (toHex(curve.pointX(sk)) === toHex(t.ticket.player)) player = sk; }
      if (!player && toHex(curve.pointX(identitySecretFor(seed))) === toHex(t.ticket.player)) player = identitySecretFor(seed);
      if (!player) { claims.push({ node, ticket: id, status: null, why: 'that ticket\'s player key is not one this seed makes' }); continue; }
      for (const slash of proofs) {
        const sig = toHex(curve.signSchnorr(slashClaimDigest({ slashId: slash, payTo }), player));
        const body = JSON.stringify({ slash, ticket: t.json, sigs: t.sigs, payTo, sig });
        const answers = await Promise.all(bases.map(async (s) => {
          try { const r = await fetcher(`${s.base}/slash-claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }); let j = null; try { j = await r.json(); } catch { j = null; } return { status: r.status, why: j && j.why }; }
          catch (e) { return { status: null, why: String((e && e.message) || e) }; }
        }));
        const took = answers.find((a) => a.status === 201 || a.status === 200);
        claims.push({ node, slash, ticket: id, status: took ? took.status : (answers[0] && answers[0].status), why: took ? null : [...new Set(answers.map((a) => a.why).filter(Boolean))].slice(0, 2).join(' | ') || 'no seat took it' });
      }
    }
  }
  return { slashes: slashes.size, claims, payTo };
}
