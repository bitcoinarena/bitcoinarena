// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// THE SEATED GATEWAYS OF A FEDERATION AND EPOCH, AS EVERY SEAT HOLDS THEM (kanban #4330 step 2, rulings #4359 and #4413): a payout goes only
// through a gateway seated for its federation in its epoch (protocol winnings-send.js payoutGateway). The standing gateway seating names node
// keys; each seated node's own signed gateway claim names its gateway's URL and Lightning key. Read here from each seated node's
// GET /gateway-claim?federation=, checked (signature, node, federation); a node with no standing claim is no payout gateway.
// ONE GATEWAY PER SEATED NODE, THE SAME AT EVERY SEAT (kanban #4840, audit wf20 e0-collusion-custody 1): a seated node that signed two claims
// naming two gateways served one to some seats and the other (or none) to the rest; each seat took what it was served, the seats' payout
// gateway orders split, every plan through that node was refused by the other half and its payouts stayed HELD all epoch. Now every seat also
// reads the claims the other seats hold for each seated node (GET /gateway-claim?federation=&node=, `peers`) and keeps what it saw (`held`):
// a node whose validly signed claims name one gateway is seated at it, whichever seat read it; a node seen signing two different gateways
// (URL or Lightning key) for the federation EQUIVOCATED and is no payout gateway at any seat that sees both - the claims are the proof, and
// every seat serves them, so the seats converge on the same order whatever each node served to whom. A claim's renewal (new atMs, same
// gateway) is no equivocation; a gateway that moved within an epoch serves no payout of that epoch at any seat (the next epoch reads anew).
import { checkGatewayClaim, bareGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';
import { gatewayUrlKey } from '../../arena-protocol/src/winnings-send.js';

export const PEERS_MAX = 32;          // kanban #4840: the other seats asked per seated node, at most
const CLAIMS_KEPT = 2;                // two different gateways are the proof: nothing more is kept per node

/** The gateway a claim names, as two claims are compared (kanban #4840): its URL as payoutGatewayOrder matches it, and its Lightning key. */
export const claimGatewayKey = (c) => `${gatewayUrlKey(c.gatewayUrl)}|${String(c.lightningPubkey).toLowerCase()}`;

/**
 * `seats`: the standing seating's node keys (hex); `endpointOf(node)` its http base or null; `getJson(url)` the answer or null;
 * `verify(sig, hash, key)` BIP-340; `peers`: the other seats' http bases (kanban #4840), each asked for the claims it holds per node for `epoch`;
 * `held`: { node: [claim] } of an earlier read (its `claims`). -> { seated: [{ node, url, lightningPublicKey }], unread: [node],
 * equivocated: [node], claims: { node: [claim] } } in the seating's order.
 */
// A NODE THAT MOVED ITS GATEWAY DID NOT EQUIVOCATE (kanban #6329): its claims from before the epoch are public and signed too, and one of them handed on beside
// the claim it stands by now read as a second gateway. `since`, `until`: the times (ms) of the seating's first block and of the block the seating after it takes
// over at, the same at every seat. A claim signed inside them stands before one signed outside; two gateways inside them still equivocate, and so do two of
// which neither is inside. null: not known, every claim is alike.
export async function readSeatedGateways({ federationId, epoch = null, seats, endpointOf, getJson, verify, peers = [], held = {}, since = null, until = null }) {
  const inside = (g) => (since === null || Number(g.atMs) >= since) && (until === null || Number(g.atMs) < until);
  const fid = String(federationId || '').toLowerCase();
  const seated = [], unread = [], equivocated = [], claims = {};
  const seen = new Set();
  const ofEpoch = Number.isSafeInteger(epoch) && epoch >= 0 ? `&epoch=${epoch}` : '';
  const askPeers = [...new Set((Array.isArray(peers) ? peers : []).filter((p) => typeof p === 'string' && p).map((p) => p.replace(/(?<!\/)\/+$/, '')))].slice(0, PEERS_MAX);
  for (const raw of Array.isArray(seats) ? seats : []) {
    const node = typeof raw === 'string' ? raw.toLowerCase() : null;
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const valid = (g) => { try { return !!(g && typeof g === 'object' && g.node === node && String(g.federationId).toLowerCase() === fid && checkGatewayClaim(g, verify).ok); } catch { return false; } };
    // the first claim seen for each gateway is kept (a renewal adds nothing), one inside the epoch's times before one outside; two gateways inside:
    // equivocated, nothing more is read for it. A gateway outside never keeps one inside from being read
    const byGateway = new Map();
    const insides = () => [...byGateway.values()].filter(inside);
    const take = (x) => { const g = insides().length < CLAIMS_KEPT ? bareGatewayClaim(x) : null; if (!g || !valid(g)) return;
      const k = claimGatewayKey(g), was = byGateway.get(k); if (!was || (inside(g) && !inside(was))) byGateway.set(k, g); };
    for (const g of (held && Array.isArray(held[node]) ? held[node] : [])) take(g);
    let own = null;
    try { const ep = endpointOf(node); own = ep ? await getJson(`${String(ep).replace(/(?<!\/)\/+$/, '')}/gateway-claim?federation=${fid}`) : null; } catch { own = null; }
    take(own);
    // what the other seats hold for this node: each answers { claims: [claim] } (at most CLAIMS_KEPT read from each)
    const relayed = await Promise.all(askPeers.map(async (p) => { try { return await getJson(`${p}/gateway-claim?federation=${fid}&node=${node}${ofEpoch}`); } catch { return null; } }));
    for (const r of relayed) for (const g of (r && Array.isArray(r.claims) ? r.claims.slice(0, CLAIMS_KEPT) : [])) take(g);
    const kept = (insides().length ? insides() : [...byGateway.values()]).slice(0, CLAIMS_KEPT);
    if (kept.length) claims[node] = kept;
    if (kept.length > 1) equivocated.push(node);
    else if (kept.length === 1) seated.push({ node, url: kept[0].gatewayUrl, lightningPublicKey: String(kept[0].lightningPubkey).toLowerCase() });
    else unread.push(node);
  }
  return { seated, unread, equivocated, claims };
}
