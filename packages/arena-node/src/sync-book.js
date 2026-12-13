// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE SYNC SERVERS A SEAT KNOWS (kanban #3930 step 2, #3994; spec §24C.1 "Who is a sync server"). No role byte in the bonded
// advertisement for 2.0 (a sixth index is not safe for every decoder in a mixed 1.9 / 2.0 network): a sync server is a census node
// with bond >= bond_min, in the census for at least 1008 blocks, that holds a valid signed SYNC_ANNOUNCE not older than 7 days. Seats
// carry and list the announcements as they do address announcements (address-book.js): POST /sync-announcement hands one in, GET
// /sync-servers lists the newest valid one per census node that qualifies, each seat pushes its own and pulls the others'.
import { decodeSyncAnnounce, SYNC_VERSION } from '../../arena-client/src/sync-crypto.js';
import { nodeBonds } from '../../arena-protocol/src/census.js';

export const SYNC_ANNOUNCE_MAX_AGE_MS = 7 * 24 * 3600e3;
export const SYNC_CENSUS_BLOCKS = 1008;
const FUTURE_SKEW_MS = 10 * 60e3;

const toHex = (b) => Buffer.from(b).toString('hex');
const keyHex = (k) => (k instanceof Uint8Array ? toHex(k) : String(k || '').toLowerCase());

/**
 * The servers among `entries` (census entries: pubkey, bondSats, height, advert.operatorId) at `tip`: each node's bonds summed
 * (census.js nodeBonds), the sum at least `bondMinSats`, its oldest bond output at least SYNC_CENSUS_BLOCKS below the tip, and an
 * announcement `held` (node hex -> { bytes, atMs, oprfPub, maxRecord }) of at most 7 days. `endpointOf(entry)`: where it is reached.
 * As ruled (12028): Q1 the floor is the census floor - the network's lowest bond_min, a node's bonds summed per key as the census sums
 * them - and nothing more; Q2 the age is that of the node's oldest UNSPENT bond output, confirmed at least 1008 blocks before the tip the
 * seat reads, the node in the census at that tip (the entries are that census: each at least census_confirmations deep). A spent bond
 * gives no age and no weight, even in a list handed in with it.
 */
export function syncServersOf({ entries, tip, held, bondMinSats, nowMs, endpointOf = () => null }) {
  const since = new Map();
  const live = (entries || []).filter((e) => e && !e.spent);
  for (const e of live) {
    const k = keyHex(e.pubkey || (e.advert && e.advert.nodePubkey));
    const h = Number(e.height);
    if (!Number.isInteger(h)) continue;
    if (!since.has(k) || h < since.get(k)) since.set(k, h);
  }
  const out = [];
  for (const g of nodeBonds(live)) {
    const k = String(g.pubkey).toLowerCase();
    const a = held.get(k);
    if (!a) continue;
    if (g.bondSats < BigInt(bondMinSats)) continue;
    const s = since.get(k);
    if (!Number.isInteger(s) || !Number.isInteger(tip) || tip - s < SYNC_CENSUS_BLOCKS) continue;
    if (nowMs - Number(a.atMs) > SYNC_ANNOUNCE_MAX_AGE_MS) continue;
    let endpoint = null; try { endpoint = endpointOf(g.entry) || null; } catch { endpoint = null; }
    out.push({ node: k, operatorId: g.operatorId || '', bondSats: String(g.bondSats), censusSince: s, endpoint,
      oprfPub: a.oprfPub, maxRecord: a.maxRecord, atMs: Number(a.atMs), announce: a.hex });
  }
  return out.sort((x, y) => (x.node < y.node ? -1 : 1));
}

/** The book: announcements of census nodes, newest per node, kept in the store (a restart keeps them). */
export function createSyncBook({ db, nowMs = () => Date.now(), isCensusNode = () => null, ownKey = null }) {
  db.exec('CREATE TABLE IF NOT EXISTS sync_announcements (node TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const held = new Map();
  const readHex = (hex) => {
    try {
      if (typeof hex !== 'string' || !/^[0-9a-fA-F]{2,600}$/.test(hex)) return null;
      const a = decodeSyncAnnounce(new Uint8Array(Buffer.from(hex, 'hex')));
      if (!a.valid || a.version !== SYNC_VERSION) return null;
      return { node: toHex(a.node), atMs: Number(a.atMs), oprfPub: toHex(a.oprfPub), maxRecord: a.maxRecord, hex: hex.toLowerCase() };
    } catch { return null; }
  };
  for (const r of db.prepare('SELECT body FROM sync_announcements').all()) { const a = readHex(r.body); if (a) held.set(a.node, a); }
  const me = ownKey ? String(ownKey).toLowerCase() : null;
  /** One in: checked (signature, version, at most 7 days old, not ahead of this clock), a census node's, its newest. -> { ok, kept, status, why }. */
  function take(hex, { self = false } = {}) {
    const a = readHex(hex);
    if (!a) return { ok: false, status: 400, why: 'not a valid signed SYNC_ANNOUNCE (hex)' };
    const now = nowMs();
    if (a.atMs > now + FUTURE_SKEW_MS) return { ok: false, status: 400, why: 'at_ms is ahead of this seat\'s clock' };
    if (now - a.atMs > SYNC_ANNOUNCE_MAX_AGE_MS) return { ok: false, status: 400, why: 'older than 7 days' };
    if (!self && a.node !== me && isCensusNode(a.node) !== true) return { ok: false, status: 409, why: 'not a node of this seat\'s census' };
    const have = held.get(a.node);
    if (have && have.atMs >= a.atMs) return { ok: true, kept: false };
    held.set(a.node, a);
    db.prepare('INSERT INTO sync_announcements (node, body) VALUES (?, ?) ON CONFLICT(node) DO UPDATE SET body = excluded.body').run(a.node, a.hex);
    return { ok: true, kept: true };
  }
  /** Only census nodes are listed (a key the census no longer names is not served, and its row is overwritten when it comes back). */
  const censusHeld = () => new Map([...held].filter(([k]) => k === me || isCensusNode(k) !== false));
  return { take, held: censusHeld, servers: (o) => syncServersOf({ ...o, held: censusHeld(), nowMs: nowMs() }) };
}

/** Push this node's announcement to every census seat; pull up to `count` seats' lists. -> { pushed, pulled, kept }. */
export async function gossipSyncAnnouncements({ own, entries, book, ownKey, endpointOf, post, get, count = 8, random = Math.random }) {
  const me = String(ownKey).toLowerCase();
  const roots = new Set();
  for (const e of entries || []) {
    if (keyHex(e.pubkey) === me) continue;
    let at = null; try { at = endpointOf(e); } catch { at = null; }
    if (at) roots.add(String(at).replace(/^ws(s?):/i, 'http$1:').replace(/(?<!\/)\/+$/, ''));
  }
  let pushed = 0, pulled = 0, kept = 0;
  if (own) await Promise.all([...roots].map(async (r) => { try { if (await post(`${r}/sync-announcement`, { announce: own })) pushed++; } catch { /* the next round */ } }));
  const census = new Set((entries || []).map((e) => keyHex(e.pubkey)));
  const picked = [...roots].map((r) => [random(), r]).sort((a, b) => a[0] - b[0]).slice(0, count).map(([, r]) => r);
  await Promise.all(picked.map(async (r) => {
    try {
      const body = await get(`${r}/sync-servers`);
      const list = body && Array.isArray(body.servers) ? body.servers : [];
      pulled++;
      for (const s of list.filter((x) => x && census.has(String(x.node))).slice(0, census.size)) { try { if (book.take(s.announce).kept) kept++; } catch { /* the next */ } }
    } catch { /* a 1.9 seat answers 404: nothing to take */ }
  }));
  return { roots: roots.size, pushed, pulled, kept };
}
