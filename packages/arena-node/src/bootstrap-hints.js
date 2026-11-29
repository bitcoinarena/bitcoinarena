// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// GET /bootstrap (kanban #3969, spec §25A.3 item 2): the census endpoints this node holds, as hints for a page that is looking for nodes.
// A hint is an address that may be a node and is trusted for nothing: the page verifies the census itself (§25.1) and keeps a node only
// when it answers as the key the census names. At most BOOTSTRAP_MOST endpoints, newest advertisements first (the height of the bond's
// newest advertisement update, else the bond's own height), one per node key, a newer signed address announcement beside the advertised
// endpoint (§25A.3: it replaces the advertised endpoint until the advertisement is updated). Nothing else rides it (§25A.3): no gateways,
// federations, arbitration set or route.

export const BOOTSTRAP_FORMAT = 'arena-bootstrap/1';
export const BOOTSTRAP_MOST = 64;
const ENDPOINT_MOST = 512;

const hex = (b) => Buffer.from(b).toString('hex');
const endpointText = (v) => {
  const s = String(v || '');
  if (!s || s.length > ENDPOINT_MOST) return null;
  try { const u = new URL(s); return /^(https?|wss?):$/.test(u.protocol) ? s : null; } catch { return null; }
};

/**
 * The hints out of census entries ({ pubkey, height?, updatedBy?: { height }, advert: { endpoint, operatorId } }).
 * `announcedOf(entry)` answers the node's newer announced endpoint or null. Answers [{ node, operator, endpoint, announced?, height }].
 */
export function bootstrapHints(entries, { announcedOf = () => null, most = BOOTSTRAP_MOST } = {}) {
  const byNode = new Map();
  for (const e of entries || []) {
    if (!e || !e.pubkey || !e.advert || e.advert.serving === false) continue;
    const endpoint = endpointText(e.advert.endpoint);
    if (!endpoint) continue;
    const node = hex(e.pubkey);
    const height = Number((e.updatedBy && e.updatedBy.height) ?? e.height ?? 0) || 0;
    const had = byNode.get(node);
    if (had && had.height >= height) continue;
    let announced = null;
    try { announced = endpointText(announcedOf(e)); } catch { announced = null; }
    byNode.set(node, { node, operator: String(e.advert.operatorId || ''), endpoint, ...(announced && announced !== endpoint ? { announced } : {}), height });
  }
  return [...byNode.values()].sort((a, b) => b.height - a.height || (a.node < b.node ? -1 : a.node > b.node ? 1 : 0)).slice(0, most);
}
