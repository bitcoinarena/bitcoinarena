// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A NODE SERVES OF A ROUND'S GAME (kanban #3975, #3925 step 1, spec §25B.3, §25B.7): GET /play/<round_id> - the round's game client,
// the one HTML file whose SHA-256 its manifest's clients[] names, byte for byte - and GET /asset/<sha256> - every other file a client loads,
// content-addressed. Both with fixed headers and the node's signature over what it served (served-sig.js).
//
// The game runs top-level at the node's own origin (§25B.4): never the frontend's, never framed. So the play page's content security
// policy lets it load only from this node and talk only to this node and the round's committee endpoints (its play frames go to all seven
// seats, §11); it sets no cookie, is not framed (frame-ancestors 'none') and sends no referrer. An asset is never a page: its policy is
// "default-src 'none'; sandbox", so one opened directly runs nothing at the node's origin.
//
// 1.9 COMPATIBILITY (kanban #3921): a round is hosted by its nodes from protocol 40 (TWO_ZERO_VERSION) on; a round below it is played in the
// frontend as before, and /play refuses it by name. The login is never on a node's page (owner ruling #3930 11980/11982): /play serves only a
// game client of a round this node sits on - never the frontend, whose HTML a node serves only as a download (/app/, kanban #3969).
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toHex } from '../../arena-protocol/src/hash.js';
import { TWO_ZERO_VERSION } from '../../arena-protocol/src/constants.js';
import { contentTypeOf } from './app-bundle.js';
import { servedHeader, SERVED_HEADER, SERVED_KIND } from '../../arena-protocol/src/served-sig.js';

export const PLAY_MIN_PROTOCOL = TWO_ZERO_VERSION;
const sha = (b) => createHash('sha256').update(b).digest('hex');

/** Whether a round of protocol `v` is hosted by its nodes (§25B), i.e. 40 or later. */
export const hostedRound = (v) => Number.isInteger(Number(v)) && Number(v) >= PLAY_MIN_PROTOCOL;

/** The origin a committee endpoint is reached at, as http(s) and ws(s) for connect-src, or [] for anything that is not a plain URL. */
export function connectOriginsOf(endpoint) {
  let u;
  try { u = new URL(String(endpoint)); } catch { return []; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || u.username || u.password || !/^[A-Za-z0-9.[\]:-]+$/.test(u.host)) return [];
  const tls = u.protocol === 'https:' || u.protocol === 'wss:';
  return [`${tls ? 'https' : 'http'}://${u.host}`, `${tls ? 'wss' : 'ws'}://${u.host}`];
}

/** The play page's content security policy: scripts, styles, images, media, fonts, workers from this node; connections to it and `peers`. */
export function playCsp(peers = []) {
  const connect = [...new Set(peers.flatMap(connectOriginsOf))].sort();
  return ["default-src 'none'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'", "worker-src 'self' blob:",
    `connect-src ${['\'self\'', ...connect].join(' ')}`, "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');
}
export const ASSET_CSP = "default-src 'none'; sandbox";

/** The headers every /play and /asset answer carries beside its own (no cookie is ever set). */
export const SERVED_COMMON = Object.freeze({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY' });

/**
 * The client a node serves for game `g` (a hosted entry: manifest, clientUrls): the file of clientUrls whose bytes hash to the first hash of
 * the manifest's clients[] (hash order) that the node holds. { ok, hash, bytes } or { ok: false, why }. Read and hashed at every ask: a client
 * that changed on disk is not served.
 */
export function clientOf(g) {
  const named = (g && g.manifest && Array.isArray(g.manifest.clients) ? g.manifest.clients : []).map(toHex);
  if (!named.length) return { ok: false, why: 'that game names no client in its manifest' };
  const held = new Map();
  for (const u of (g && g.clientUrls) || []) {
    let bytes; try { bytes = readFileSync(new URL(u)); } catch { continue; }
    const h = sha(bytes);
    if (named.includes(h) && !held.has(h)) held.set(h, bytes);
  }
  for (const h of [...named].sort()) if (held.has(h)) return { ok: true, hash: h, bytes: held.get(h) };
  return { ok: false, why: 'this node holds no client of that game whose bytes its manifest names' };
}

/**
 * The asset index of the hosted games: hash -> { hash, url, type, size } (plugins.js assetsOf). `file(hash)` answers { ok, abs, size, type } or
 * { ok: false, status, why }: each file is hashed once, again only when its size or mtime moved (as app-bundle.js), so a changed file is never
 * served and a large one is not read again at every ask. The caller streams `abs`.
 */
export function assetIndex(gamesOf) {
  const checked = new Map();   // abs path -> { stamp, ok }
  return {
    file(hash) {
      let a = null;
      for (const g of gamesOf()) { const x = g && g.assets instanceof Map ? g.assets.get(hash) : null; if (x) { a = x; break; } }
      if (!a) return { ok: false, status: 404, why: 'no game this node hosts carries that asset' };
      let abs, st;
      try { abs = fileURLToPath(a.url); st = statSync(abs); } catch { return { ok: false, status: 503, why: 'this node is missing that asset on disk' }; }
      const stamp = `${st.size}:${st.mtimeMs}`;
      let c = checked.get(abs);
      if (!c || c.stamp !== stamp) {
        let ok = false; try { ok = sha(readFileSync(abs)) === hash; } catch { ok = false; }
        c = { stamp, ok }; checked.set(abs, c);
        if (checked.size > 8192) checked.delete(checked.keys().next().value);
      }
      if (!c.ok) return { ok: false, status: 503, why: 'that asset changed on this node\'s disk: not served' };
      return { ok: true, abs, size: st.size, type: contentTypeOf(`a.${a.type}`) };
    },
  };
}

/**
 * WHAT THIS NODE WOULD SERVE FOR A ROUND, OR WHY NOT (kanban #3976: /play and /hosting/ready ask the same): a round it holds, of protocol 40
 * or later, whose game it hosts, that it sits on (its game or settlement committee as the roster draws it), and a client of that game whose
 * bytes the manifest names. { ok: true, g, client: { hash, bytes } } or { ok: false, status, why }.
 */
export function servingCheck({ contract, hosted, committeeOf, nodePubkey }) {
  if (!contract) return { ok: false, status: 404, why: 'this node holds no such round' };
  if (!hostedRound(contract.protocolVersion))
    return { ok: false, status: 409, why: `a round below protocol ${PLAY_MIN_PROTOCOL} is played in the frontend, not hosted by its nodes (this one is ${contract.protocolVersion})` };
  const g = hosted.get(toHex(contract.gameId));
  if (!g) return { ok: false, status: 404, why: 'this node does not host that round\'s game' };
  // ONLY A ROUND THIS NODE SITS ON (§25B.3): its game or settlement committee as the roster draws it
  const me = toHex(nodePubkey);
  let drawn = false, answered = false, why = null;
  for (const role of ['game', 'settlement']) {
    let got; try { got = committeeOf(role); } catch (e) { got = { ok: false, why: e.message }; }
    if (!got || !got.ok) { why = got ? got.why : 'no answer'; continue; }
    answered = true;
    if ((got.committee || []).some((e) => toHex(e.pubkey) === me)) drawn = true;
  }
  if (!answered) return { ok: false, status: 503, why: `this node cannot read that round's committee now: ${why}` };
  if (!drawn) return { ok: false, status: 404, why: 'this node does not sit on that round' };
  const client = clientOf(g);
  if (!client.ok) return { ok: false, status: 404, why: client.why };
  return { ok: true, g, client };
}

/**
 * THE ANSWER OF GET /play/<round_id> (server.js): `contract` the round as this node holds it (null: none), `hosted` the games it hosts,
 * `committeeOf(role)` the roster's draw ({ ok, committee: [{ pubkey }], why }), `peersOf()` the committee's endpoints, `nodePubkey` and
 * `sign(digest)` this node's key, `nowSec` unix seconds. Answers { status, why } or { status: 200, headers, body }.
 */
export function playAnswer({ rid, contract, hosted, committeeOf, peersOf, nodePubkey, sign, nowSec }) {
  const s = servingCheck({ contract, hosted, committeeOf, nodePubkey });
  if (!s.ok) return { status: s.status, why: s.why };
  const client = s.client;
  let peers = []; try { peers = peersOf(); } catch { peers = []; }
  const signed = servedHeader({ kind: SERVED_KIND.PLAY, subject: rid, bodyHash: Uint8Array.from(Buffer.from(client.hash, 'hex')), time: nowSec, nodeKey: nodePubkey, sign });
  return { status: 200, body: client.bytes, headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': client.bytes.length,
    'content-security-policy': playCsp(peers), 'cache-control': 'no-cache, no-transform', etag: `"${client.hash}"`, 'x-arena-client': client.hash,
    [SERVED_HEADER]: signed, ...SERVED_COMMON } };
}
