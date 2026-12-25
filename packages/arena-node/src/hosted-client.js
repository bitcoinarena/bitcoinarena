// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A NODE SERVES OF A ROUND'S GAME (kanban #3975, #3925 step 1, spec §25B.3, §25B.7): GET /play/<round_id> - the round's game client,
// the one HTML file whose SHA-256 its manifest's clients[] names, byte for byte - and GET /asset/<sha256> - every other file a client loads,
// content-addressed. Both with fixed headers and the node's signature over what it served (served-sig.js).
//
// The game runs top-level at the node's own origin (§25B.4): never the frontend's, never framed. So the play page's content security
// policy lets it load only from this node and talk only to this node and the round's committee endpoints (its play frames go to all seven
// seats, §11); it sets no cookie and sends no referrer. FRAMED BY THE LOBBY IN THE PLAYER'S OWN TAB (kanban #5126, the owner 2026-12-15: "Keine neuen
// Tabs für Einsätze"): the login page may frame it (frame-ancestors https:, and http: for a node at a plain http address - a devnet), so a stake or
// an order is confirmed in the lobby's own overlay; the game still runs at the node's origin, cross-origin to the lobby (no storage, no script
// of the other), and asks only window.parent at the login page's origin named in its handoff (tools/hosted-games/hosted.js). An asset is never a page: its policy is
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
import { hostingOriginOf } from '../../arena-protocol/src/hosting-origin.js';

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

/** The origin of a node's own address (http(s) or ws(s) URL, or a bare host[:port] with `scheme`), as http(s)://host[:port], or null. */
export function httpOriginOf(address, scheme = 'https') {
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(String(address)) ? String(address) : `${scheme}://${address}`); } catch { return null; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) || u.username || u.password || !/^[A-Za-z0-9.[\]:-]+$/.test(u.host)) return null;
  return `${u.protocol === 'https:' || u.protocol === 'wss:' ? 'https' : 'http'}://${u.host.toLowerCase()}`;
}

/**
 * THE INLINE CODE OF A PINNED CLIENT, BY HASH (kanban #3975 ruling, card comment 12053): every <script> element without a src attribute and every
 * <style> element of the file, in file order, as 'sha256-<base64>' of the exact text between its start tag and its end tag - what a browser
 * hashes. Derived from the pinned bytes alone, so every node (and every prober comparing the header) gets the same list.
 */
export function inlineHashes(bytes, tag) {
  const html = Buffer.from(bytes).toString('utf8');
  // ONE PASS, LINEAR (kanban #5400): a lazy whole-block regex re-scanned to the end from every opener with no closer - quadratic, 512 KiB of
  // '<script>' openers took ~5 s of the seat thread per GET /play. Same blocks as /<tag\b([^>]*)>([\s\S]*?)<\/tag\s*>/gi: the first '>' after
  // the opener ends it, the first closer after that ends the block; an opener with no '>' or no closer after it means none later has one either
  const open = tag === 'script' ? /<script\b/gi : /<style\b/gi;
  const close = tag === 'script' ? /<\/script\s*>/gi : /<\/style\s*>/gi;
  const out = [];
  for (let pos = 0; ;) {
    open.lastIndex = pos; const o = open.exec(html); if (!o) break;
    const gt = html.indexOf('>', o.index + o[0].length); if (gt < 0) break;
    close.lastIndex = gt + 1; const c = close.exec(html); if (!c) break;
    pos = c.index + c[0].length;
    if (tag === 'script' && /(^|\s)src\s*=/i.test(html.slice(o.index + o[0].length, gt))) continue;
    out.push(`'sha256-${createHash('sha256').update(html.slice(gt + 1, c.index), 'utf8').digest('base64')}'`);
  }
  return out;
}

/**
 * The play page's content security policy (kanban #3975 ruling, comment 12053): no 'unsafe-inline', no 'unsafe-eval', no 'unsafe-hashes' - a
 * hosted client shows other players' data, and with 'unsafe-inline' one unescaped string would be code with the entry's session key. Code,
 * styles, images, media, fonts and workers only from this node's /asset/ (and its inline code by hash); connections to this node and `peers`
 * (the round's committee endpoints). 'wasm-unsafe-eval' stays (WebAssembly builds). `origin` this node's own origin, `client` the pinned bytes.
 */
export function playCsp({ origin, client, peers = [] }) {
  const own = httpOriginOf(origin);
  if (!own) throw new Error('a play policy names this node\'s own origin');
  const asset = `${own}/asset/`;
  const mine = connectOriginsOf(own);
  const connect = [...new Set(peers.flatMap(connectOriginsOf))].filter((o) => !mine.includes(o)).sort();
  return ["default-src 'none'", ['script-src', asset, ...inlineHashes(client, 'script'), "'wasm-unsafe-eval'"].join(' '),
    ['style-src', asset, ...inlineHashes(client, 'style')].join(' '),
    `img-src ${asset} data: blob:`, `media-src ${asset} data: blob:`, `font-src ${asset} data: blob:`, `worker-src ${asset} blob:`,
    `connect-src ${[...mine, ...connect].join(' ')}`, "frame-src 'none'", "form-action 'none'", "base-uri 'none'", `frame-ancestors ${frameAncestorsOf(own)}`].join('; ');
}
/** Who may frame a play page (kanban #5126): any https page - the login page wherever it is served - and, at a plain http node (a devnet), http too. */
export const frameAncestorsOf = (own) => (/^http:/.test(String(own)) ? 'https: http:' : 'https:');
export const ASSET_CSP = "default-src 'none'; sandbox";

/** The headers every /play and /asset answer carries beside its own (no cookie is ever set). */
export const SERVED_COMMON = Object.freeze({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin', 'x-frame-options': 'DENY' });
/** A play page's (kanban #5126): the same without x-frame-options DENY - its policy's frame-ancestors says who may frame it. */
export const PLAY_COMMON = Object.freeze(Object.fromEntries(Object.entries(SERVED_COMMON).filter(([k]) => k !== 'x-frame-options')));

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
 *
 * ONE GAME'S UNSIGNED TYPE DOES NOT DECIDE HOW ANOTHER GAME'S BYTES ARE SERVED (kanban #4633): an asset's type is signed by nobody, and any
 * author can list another game's public asset bytes in his own package under another type (an honest game's script as `txt`, its wasm as
 * `data`) - served first-game-wins, the honest game's page broke on every seat hosting both. Every hosted game's claim for the hash is read,
 * a binary type counts only when the bytes carry its signature (assetTypeOf), and the most specific claim is served, whatever the order of
 * the games: a generic `txt`/`data`/`bin` never displaces the type a page needs, and none of them is ever served as a script it is not.
 */
export function assetIndex(gamesOf) {
  const checked = new Map();   // abs path -> { stamp, ok }
  return {
    file(hash, dest) {
      let a = null; const claims = new Set();   // kanban #4633: every hosted game's type for these bytes, not the first game's
      for (const g of gamesOf()) { const x = g && g.assets instanceof Map ? g.assets.get(hash) : null; if (x) { if (!a) a = x; claims.add(x.type); } }
      if (!a) return { ok: false, status: 404, why: 'no game this node hosts carries that asset' };
      let abs, st;
      try { abs = fileURLToPath(a.url); st = statSync(abs); } catch { return { ok: false, status: 503, why: 'this node is missing that asset on disk' }; }
      const stamp = `${st.size}:${st.mtimeMs}`;
      let c = checked.get(abs);
      if (!c || c.stamp !== stamp) {
        let ok = false, head = null; try { const b = readFileSync(abs); ok = sha(b) === hash; head = b.subarray(0, 16); } catch { ok = false; }
        c = { stamp, ok, head }; checked.set(abs, c);
        if (checked.size > 8192) checked.delete(checked.keys().next().value);
      }
      if (!c.ok) return { ok: false, status: 503, why: 'that asset changed on this node\'s disk: not served' };
      // kanban #6029: the answer hangs on Sec-Fetch-Dest only when two games claim two types for these bytes. Said for every file, a script the lobby
      // fetched ahead (dest empty) was no cache hit for the play page's <script> (dest script): 5 MB again, after the stake
      return { ok: true, varies: claims.size > 1, abs, size: st.size, type: contentTypeOf(`a.${assetTypeOf(claims, c.head, dest) || a.type}`) };
    },
  };
}

// kanban #4633: the binary types whose bytes say what they are - a claim of one counts only when the bytes carry its signature
const MAGIC = Object.freeze({
  wasm: (b) => b.length >= 4 && b[0] === 0 && b[1] === 0x61 && b[2] === 0x73 && b[3] === 0x6d,
  png: (b) => b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  gif: (b) => b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'GIF8',
  jpg: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  jpeg: (b) => MAGIC.jpg(b),
  webp: (b) => b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  wav: (b) => b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE',
  ogg: (b) => b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'OggS',
  woff: (b) => b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'wOFF',
  woff2: (b) => b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'wOF2',
  ico: (b) => b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0,
});
// the most specific first: a type whose bytes prove it, then the types a browser loads only under their own content type (nosniff), then the
// rest, and last the generic ones any game can read with fetch whatever the content type. kanban #5399: css and json rank above js/mjs, so a
// claim never upgrades a stylesheet or JSON file to a script; a script asked as a script still comes as one (DEST_TYPES).
const TYPE_RANK = ['wasm', 'png', 'gif', 'jpg', 'jpeg', 'webp', 'wav', 'ogg', 'woff', 'woff2', 'ico', 'css', 'json', 'js', 'mjs',
  'ttf', 'mp3', 'mp4', 'webm', 'unityweb', 'bin', 'data', 'txt'];
// kanban #5399: what a browser asks for (its Sec-Fetch-Dest) picks among the claims the types that load there - an honest game's
// <link rel=stylesheet> gets css, its <script> or worker gets js, its JSON module import gets json, whatever another hosted game claims
const SCRIPT_TYPES = ['js', 'mjs'];
const DEST_TYPES = Object.freeze({ style: ['css'], json: ['json'], script: SCRIPT_TYPES, worker: SCRIPT_TYPES, sharedworker: SCRIPT_TYPES,
  serviceworker: SCRIPT_TYPES, audioworklet: SCRIPT_TYPES, paintworklet: SCRIPT_TYPES });

/**
 * The type an asset is served as when the hosted games list it under `claims` (a Set of ASSET_TYPES), its bytes beginning with `head`
 * (kanban #4633): a binary type counts only when the bytes carry its signature, and of the rest the most specific (TYPE_RANK) wins - the
 * same answer whatever order the games are hosted in; `dest` (the request's Sec-Fetch-Dest, kanban #5399) narrows the claims to the types
 * that load there when one of them stands. null when no claim stands (the caller then serves the first game's, as before).
 */
export function assetTypeOf(claims, head, dest) {
  const b = Buffer.isBuffer(head) ? head : Buffer.alloc(0);
  let standing = [...(claims || [])].filter((t) => TYPE_RANK.includes(t) && (!MAGIC[t] || MAGIC[t](b)));
  if (!standing.length) return null;
  const want = Object.hasOwn(DEST_TYPES, dest) ? standing.filter((t) => DEST_TYPES[dest].includes(t)) : [];
  if (want.length) standing = want;   // kanban #5399
  return standing.sort((x, y) => TYPE_RANK.indexOf(x) - TYPE_RANK.indexOf(y))[0];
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
 * ONE NODE, ONE ORIGIN (kanban #3977, spec §25B.2): a node whose public address is a path under a shared host (or not an origin of its own
 * for another reason, arena-protocol hosting-origin.js) cannot host - /play and /hosting/ready refuse, 409 with the reason, so a page or a
 * prober passes it over. Its seat is served as before. `address` this node's public address (a local seat: the Host it was asked by).
 */
export function ownOriginCheck(address) {
  const o = hostingOriginOf(address);
  return o.origin ? { ok: true, origin: o.origin } : { ok: false, status: 409, why: `this node cannot host: ${o.why}` };
}

/**
 * NO OWNER KEY WHERE GAMES RUN (kanban #4858, pre-release audit K-01): a hosted client runs top-level at this node's public origin, with
 * that origin's storage - and the owner page keeps the owner seed or nsec in its origin's localStorage. A sandboxed play policy (an opaque
 * origin) would break every pinned client (its <script integrity> tags load /asset/ without CORS, which fails at an opaque origin), so the
 * owner page stays off the hosting origin instead: true when a request (its `headers`) reached this node at its public address `publicEndpoint`
 * - its Host is that address's host (any case, a default port dropped) - or came through a proxy (forwarding headers) while the node has a
 * public address. The owner area is then on the node's own machine (127.0.0.1) or on the Arena site's owner page.
 */
export function atHostingOrigin(publicEndpoint, headers = {}) {
  if (!publicEndpoint) return false;
  if (['x-forwarded-for', 'x-forwarded-host', 'cf-connecting-ip', 'forwarded', 'x-real-ip'].some((h) => headers[h] !== undefined)) return true;
  let pub; try { pub = new URL(/^[a-z]+:\/\//i.test(String(publicEndpoint)) ? String(publicEndpoint) : `https://${publicEndpoint}`); } catch { return true; }
  const host = String(headers.host || '').trim().toLowerCase().replace(/:(80|443)$/, '');
  return host === pub.hostname.toLowerCase() || host === pub.host.toLowerCase();
}

/**
 * THE ANSWER OF GET /play/<round_id> (server.js): `contract` the round as this node holds it (null: none), `hosted` the games it hosts,
 * `committeeOf(role)` the roster's draw ({ ok, committee: [{ pubkey }], why }), `peersOf()` the committee's endpoints, `nodePubkey` and
 * `sign(digest)` this node's key, `nowSec` unix seconds, `origin` this node's own origin (its public address). Answers { status, why } or { status: 200, headers, body }.
 */
export function playAnswer({ rid, contract, hosted, committeeOf, peersOf, nodePubkey, sign, nowSec, origin }) {
  const s = servingCheck({ contract, hosted, committeeOf, nodePubkey });
  if (!s.ok) return { status: s.status, why: s.why };
  const own = ownOriginCheck(origin);
  if (!own.ok) return { status: own.status, why: own.why };
  const client = s.client;
  let peers = []; try { peers = peersOf(); } catch { peers = []; }
  let csp; try { csp = playCsp({ origin, client: client.bytes, peers }); } catch (e) { return { status: 503, why: `this node cannot name its own origin: ${e.message}` }; }
  const signed = servedHeader({ kind: SERVED_KIND.PLAY, subject: rid, bodyHash: Uint8Array.from(Buffer.from(client.hash, 'hex')), time: nowSec, nodeKey: nodePubkey, sign });
  return { status: 200, body: client.bytes, headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': client.bytes.length,
    'content-security-policy': csp, 'cache-control': 'no-cache, no-transform', etag: `"${client.hash}"`, 'x-arena-client': client.hash,
    [SERVED_HEADER]: signed, ...PLAY_COMMON } };
}
