// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// THE SEATED GATEWAYS OF A FEDERATION AND EPOCH, AS EVERY SEAT HOLDS THEM (kanban #4330 step 2, rulings #4359 and #4413): a payout goes only
// through a gateway seated for its federation in its epoch (protocol winnings-send.js payoutGateway). The standing gateway seating names node
// keys; each seated node's own signed gateway claim names its gateway's URL and Lightning key. Read here from each seated node's
// GET /gateway-claim?federation=, checked (signature, node, federation); a node with no standing claim is no payout gateway.
import { checkGatewayClaim } from '../../arena-protocol/src/gateway-claim.js';

/**
 * `seats`: the standing seating's node keys (hex); `endpointOf(node)` its http base or null; `getJson(url)` the answer or null;
 * `verify(sig, hash, key)` BIP-340. -> { seated: [{ node, url, lightningPublicKey }], unread: [node] } in the seating's order.
 */
export async function readSeatedGateways({ federationId, seats, endpointOf, getJson, verify }) {
  const fid = String(federationId || '').toLowerCase();
  const seated = [], unread = [];
  const seen = new Set();
  for (const raw of Array.isArray(seats) ? seats : []) {
    const node = typeof raw === 'string' ? raw.toLowerCase() : null;
    if (!node || seen.has(node)) continue;
    seen.add(node);
    let g = null;
    try { const ep = endpointOf(node); g = ep ? await getJson(`${String(ep).replace(/\/+$/, '')}/gateway-claim?federation=${fid}`) : null; } catch { g = null; }
    let ok = false;
    try { ok = !!(g && g.node === node && String(g.federationId).toLowerCase() === fid && checkGatewayClaim(g, verify).ok); } catch { ok = false; }
    if (ok) seated.push({ node, url: g.gatewayUrl, lightningPublicKey: String(g.lightningPubkey).toLowerCase() });
    else unread.push(node);
  }
  return { seated, unread };
}
