// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE GAMES FIRST, THEN THE GAME'S CLIENT (2026-10-06: "the lobby lists the games the reachable nodes
// host, then that game's rounds; the page loads the plugin's client by the manifest's hash; one wallet and one seed across
// games").
//
// - `fetchGames` asks every named node GET /games and keeps a game only when the manifest a node served hashes to the game
//   id it named (game_id = H(GameManifest), §0A.3) - a node names games, it never vouches for one. A game the verified census
//   LISTS (§25A.2, game-listing.js: 7 nodes and 34 % of the bonded capital host it) is `known` and `listed`; any other is shown
//   apart with its developer key and needs the second confirmation (§0A.6). No compiled table decides it (kanban #3967); every
//   manifest whose developer signature stands is held for the round checks (game-registry.js).
// - `gameClientFile` fetches one file of a game's client and hands its bytes back only if their SHA-256 is one of the
//   manifest's clients[] - the same hashes the repo's client list pins and client-hash.mjs checks from outside the page. A
//   file the manifest does not name is never run. The page then runs it in the same origin, so the wallet and the seed
//   (sessionStorage / localStorage) are the one the player already has.
import { gameInfoDigest } from '../../arena-protocol/src/game-info.js';
import { decodeManifest, gameIdOf, isAttested, developerSignedAsync, continuesFamilyAsync } from '../../arena-protocol/src/manifest.js';
import { heldGame, holdManifest, listingOf } from '../../arena-protocol/src/game-registry.js';
import { KNOWN_GAME_ICONS } from './known-icons.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { answerJsonUpTo, bytesUpTo } from './reread.js';
import { peerAnswer, peerRows } from '../../arena-protocol/src/peer-answer.js';
// ONE SEAT'S GAME LIST IS READ UP TO A BOUND (kanban #4125, audit #1489 r70-client-2): a gzip answer of ~100 KB on the wire inflated to ~100 MB
// was held and parsed whole at every page load; GAMES_PER_SEAT counted rows only after it. Honest lists are far under it; over = that seat refused.
export const GAMES_ANSWER_MAX_BYTES = 2 * 1024 * 1024;

const GAMES_ANSWER_MS = 6000;
/** How long GET /games waits for the last seats once three quarters of them answered (kanban #3289). */
export const GAMES_MOST_MS = 500;
/** kanban #5121: once half the seats answered, the rest are waited for this long at most. */
export const GAMES_HALF_MS = 1000;
// ONE SEAT'S ANSWER IS BOUNDED (kanban #2558, audit #1489 r13: one seat listing 2000 made-up manifests cost one games read 2001
// developer-signature checks and 2002 refusals, and - signed under its own throwaway key - would have filled the lobby with tiles):
// at most this many of a seat's games are decoded and checked, the census-listed ids first. An honest seat lists every VERSION it
// still hosts: 41 on 2026-11-14 (24 btc-updown-15m, 10 rock-paper-scissors, 7 nextblock) - at 32 the newest versions were cut, and Rock
// Paper Scissors and Up or Down "cannot be loaded" on the live page (feedback #064/#065/#068): their client hashes are named only by
// v6+ / the newest. 256 keeps a flood at a bounded cost (256 signature checks a seat, against 2000) and room for many more versions.
export const GAMES_PER_SEAT = 256;
/** kanban #4148: the most live rounds (players) one seat's count may say for a game; more is no count */
export const LIVE_MAX = 1000000;

// ITS DEVELOPER SIGNED IT (kanban #1810): the signature over the manifest body's id (manifest.js manifestStands' first rule), by
// the developer key the manifest names. The client carries no crypto library (the bundle is its own source, nothing from npm): the
// check is the platform's Ed25519 (WebCrypto, as the page's pageEd25519Verify and Node's), or a `verify(sig, msg, key)` handed in
// (sync or async). Each game id is checked once per call, however many seats list it.
const webCryptoEd25519Verify = async (sig, msg, key) => {
  try {
    const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'Ed25519' }, false, ['verify']);
    return (await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, k, sig, msg)) === true;
  } catch { return false; }
};
// (kanban #3989: one key's signature, or a developer key set's threshold of distinct keys with none failing)
const gameDeveloperSigned = async (m, verify) => (await developerSignedAsync(m, verify)).ok;

/** How long one seat may take to hand the manifest of a round's game, how many are asked at once, and the longest answer read. */
export const GAME_MANIFEST_MS = 3000, GAME_MANIFEST_ASKS = 3, GAME_MANIFEST_MOST = 64 * 1024;
const manifestAsks = new Map();   // game id:round -> the ask under way. Never shared between rounds: an old round's seats answer 404, and that says nothing of another round
/**
 * THE MANIFEST OF ONE ROUND'S GAME IS HELD HERE (kanban #7935), asked by the round (GET /game-manifest, half a KB), not the whole list.
 * Held only when it hashes to the round's own game id and its developer signed it, so one honest seat is enough and none can make one up.
 * -> true once it is held; false when no seat handed one: the caller goes on as before.
 */
export function holdRoundGame({ gameId, roundHex, nodes, fetcher = fetch, verify = webCryptoEd25519Verify, ms = GAME_MANIFEST_MS } = {}) {
  if (!(gameId instanceof Uint8Array) || gameId.length !== 32) return Promise.resolve(false);
  if (heldGame(gameId)) return Promise.resolve(true);
  const id = toHex(gameId), at = `${id}:${roundHex}`, running = manifestAsks.get(at); if (running) return running;
  const one = async (node) => {
    const r = await fetcher(`${String(node).replace(/\/+$/, '')}/game-manifest?round=${roundHex}`, { signal: AbortSignal.timeout(ms) });
    if (!r || r.status !== 200) throw new Error('no manifest');
    const m = decodeManifest(await bytesUpTo(r, GAME_MANIFEST_MOST));   // an over-long answer is no manifest
    if (toHex(gameIdOf(m)) !== id || !(await gameDeveloperSigned(m, verify))) throw new Error('another game, or not its developer\'s');
    holdManifest(m); return true;
  };
  const ask = (async () => {
    const all = [...new Set((nodes || []).map(String))];
    for (let i = 0; i < all.length; i += GAME_MANIFEST_ASKS) if (await Promise.any(all.slice(i, i + GAME_MANIFEST_ASKS).map(one)).catch(() => false)) return true;
    return false;
  })().finally(() => manifestAsks.delete(at));
  manifestAsks.set(at, ask); return ask;
}

/**
 * THE GAMES THE NAMED NODES HOST: [{ id, name, title, icon, attested, known, manifest, manifestHex, nodes }], the pinned
 * games first, then by how many nodes host each; and the nodes that did not answer or served something that is not a game.
 */
// `census`: the verified census the listing is read from ({ entries }); left out, the newest the page verified (game-registry.js setListingCensus)
export async function fetchGames({ nodes, fetcher = fetch, answerMs = GAMES_ANSWER_MS, verify = webCryptoEd25519Verify, census = undefined } = {}) {
  if (!Array.isArray(nodes) || !nodes.length) throw new Error('the games are asked of the nodes a lobby was named, and it was named none');
  const unique = [...new Set(nodes.map((n) => String(n).replace(/\/+$/, '')))];
  const byId = new Map();
  const refused = [];
  // the addresses that answered a list - by address, not by the node key a node says it has: that key is signed by nobody, and
  // a node naming another's key would push the other's title out of the count below (kanban #2033)
  const answered = new Set();
  const signedById = new Map();   // game id -> its developer signed it (kanban #1810), checked once
  // THREE QUARTERS IN, THE REST GET GAMES_MOST_MS MORE (kanban #3289, measured on the live page 2026-11-22: two of 14 seats never
  // answered and every load waited the whole 2.5 s while twelve had answered in 0.4 s). Only who is waited for changes: a manifest
  // still counts by its hash and its developer's signature, a title by more than half of the seats that answered.
  let settle = null, answeredCount = 0;
  const settled = new Promise((resolve) => { settle = resolve; });
  const answers = await Promise.all(unique.map((node) => {
    const abort = new AbortController();
    const one = fetcher(`${node}/games`, { signal: AbortSignal.any ? AbortSignal.any([abort.signal, AbortSignal.timeout(answerMs)]) : AbortSignal.timeout(answerMs) })
      .then(async (r) => ({ r, body: r.ok ? peerAnswer(await answerJsonUpTo(r, GAMES_ANSWER_MAX_BYTES)) : null })).catch((e) => ({ e }));   // an over-long answer is that seat's refusal
    // AND HALF IN, THE REST GET 1 s MORE (kanban #5121, the owner 2026-12-15 15:08Z on his phone: "Finding the nodes …" stayed at 8 % while the
    // seat host's seven seats answered in 3-8 s under load and the other seven at once - three quarters were never in before the read's own limit)
    one.then(() => { answeredCount += 1; if (unique.length >= 4 && answeredCount * 4 >= unique.length * 3) setTimeout(settle, GAMES_MOST_MS);
      else if (unique.length >= 4 && answeredCount * 2 >= unique.length) setTimeout(settle, GAMES_HALF_MS); });
    return Promise.race([one, settled.then(() => { abort.abort(); return { e: new Error(`did not answer within ${GAMES_MOST_MS} ms of three quarters of the seats`) }; })]);
  }));
  for (const [k, node] of unique.entries()) {
    const { r, body, e } = answers[k];
    if (e) { refused.push(`${node}: ${e.message}`); continue; }
    if (!r.ok) { refused.push(`${node}: answered ${r.status}`); continue; }
    if (!body) { refused.push(`${node}: its answer is no listing`); continue; }   // kanban #7107: counted as no answer
    answered.add(node);
    const listed = peerRows(body.games);
    const isKnown = (g) => /^[0-9a-f]{64}$/i.test(String(g && g.id)) && listingOf(String(g.id).toLowerCase(), census).listed === true;
    const read = [...listed.filter(isKnown), ...listed.filter((g) => !isKnown(g))].slice(0, GAMES_PER_SEAT);
    if (listed.length > GAMES_PER_SEAT) refused.push(`${node}: listed ${listed.length} games, only ${GAMES_PER_SEAT} are read (kanban #2558)`);
    for (const g of read) {
      const id = String(g && g.id).toLowerCase();
      let manifest;
      try { manifest = decodeManifest(fromHex(String(g.manifest))); } catch (err) { refused.push(`${node}: game ${id.slice(0, 16)}: ${err.message}`); continue; }
      if (toHex(gameIdOf(manifest)) !== id) { refused.push(`${node}: game ${id.slice(0, 16)}: its manifest is another game`); continue; }
      // A MANIFEST ITS DEVELOPER DID NOT SIGN IS NOT A GAME (kanban #1810: one seat listed nextblock's manifest as version + 1 with a
      // zero signature, under the id that copy hashes to, and oneTilePerGame - newest version of "developer key:name" - gave it the
      // nextblock tile on every page, a game id no honest seat hosts): the hash only says the seat served those bytes, the signature
      // says the developer made them
      if (!signedById.has(id)) signedById.set(id, await gameDeveloperSigned(manifest, verify));
      if (!signedById.get(id)) { refused.push(`${node}: game ${id.slice(0, 16)}: its signature is not its developer key ${toHex(manifest.gameDevPubkey).slice(0, 16)}'s`); continue; }
      if (!byId.has(id)) {
        holdManifest(manifest);
        const listing = listingOf(id, census);
        // the title and icon are settled below, from what the answering nodes agree on (kanban #2033), never from one node
        byId.set(id, { id, name: manifest.gameName, title: manifest.gameName, icon: null, attested: isAttested(manifest),
          known: listing.listed === true, listed: listing.listed === true, listing: { nodes: listing.nodes, bps: listing.bps, why: listing.why, ...(listing.noCensus ? { noCensus: true } : {}) }, devKey: toHex(manifest.gameDevPubkey),
          manifest, manifestHex: String(g.manifest).toLowerCase(), nodes: [],
          // ITS SIGNED DESCRIPTION, AS HANDED: checked against the developer key by checkedGameInfo, never taken
          info: g.info && typeof g.info === 'object' ? g.info : null,
          // WHO PLAYS IT NOW: the lower median of what the seats say (kanban #4148; before, the highest) - the seats of a committee hold
          // the same entries, so a sum would count each player once per seat
          live: { rounds: 0, players: 0 } });
      }
      const got = byId.get(id);
      if (!got.named) Object.defineProperty(got, 'named', { value: [], enumerable: false });
      if (!got.named.some((n) => n.node === node)) got.named.push({ node, title: typeof g.title === 'string' && g.title ? g.title : null, icon: typeof g.icon === 'string' && g.icon ? g.icon : null });
      // ONE NODE, COUNTED ONCE (2026-10-14 07:42Z, a phone off the tailnet: "28 nodes" for 14): a seat reached at two
      // addresses (its Funnel name and its named tunnel) answers both with the same node key; the shown count (`nodeCount`) is of
      // distinct keys. EVERY ADDRESS STAYS IN game.nodes (kanban #3253): that key is the seat's own unsigned word, and a seat listed
      // first that named an honest seat's key pushed the honest address out of game.nodes - the shop then handed a paid item's record
      // to the liar alone. One seat at two addresses is asked twice (a purchase post is idempotent); no address is dropped on a claim.
      const key = body && /^[0-9a-f]{64}$/i.test(String(body.node)) ? String(body.node).toLowerCase() : node;
      if (!got.nodeKeys) Object.defineProperty(got, 'nodeKeys', { value: new Set(), enumerable: false });
      got.nodeKeys.add(key);
      if (!Object.prototype.hasOwnProperty.call(got, 'nodeCount')) Object.defineProperty(got, 'nodeCount', { get: () => got.nodeKeys.size, enumerable: false });
      if (got.nodes.includes(node)) continue;
      got.nodes.push(node);
      // EVERY SEAT'S INFO IS KEPT, NOT THE FIRST ONLY (kanban #2851, #1489 r26-hosting-2): one seat answering first with a made-up `info` held
      // the tile's info for good and the developer's signed one, served by the other seats, was never checked; checkedGameInfo now tries each
      // EACH INFO'S SEATS ARE COUNTED (kanban #4743): `infoSeats[i]` holds the distinct node keys that served infos[i], so checkedGameInfo
      // takes the signed info most seats serve - one seat replaying the developer's older signed info (it carries no date) no longer sets the tip
      if (g.info && typeof g.info === 'object') {
        if (!got.infos) Object.defineProperty(got, 'infos', { value: [], enumerable: false });
        if (!got.infoSeats) Object.defineProperty(got, 'infoSeats', { value: [], enumerable: false });
        const text = JSON.stringify(g.info);
        let at = got.infos.findIndex((x) => JSON.stringify(x) === text);
        if (at < 0 && got.infos.length < 8) { got.infos.push(g.info); got.infoSeats.push(new Set()); at = got.infos.length - 1; }
        if (at >= 0) got.infoSeats[at].add(key);
        if (!got.info) got.info = g.info;
      }
      // kanban #4148 (audit #4138 q90-page-hosting-1): each seat's count is its own unsigned word - kept only as a bounded integer, and the
      // tile shows the LOWER MEDIAN of the seats' counts (below), not the highest: one seat answering 1e999 set Infinity players on the tile
      if (g.live && typeof g.live === 'object') {
        const n = (x) => { const v = Number(x); return Number.isInteger(v) && v >= 0 && v <= LIVE_MAX ? v : 0; };
        if (!got.lives) Object.defineProperty(got, 'lives', { value: [], enumerable: false });
        got.lives.push({ rounds: n(g.live.rounds), players: n(g.live.players) });
      }
    }
  }
  for (const got of byId.values()) {
    if (!got.lives || !got.lives.length) continue;
    const med = (k) => got.lives.map((x) => x[k]).sort((a, b) => a - b)[Math.floor((got.lives.length - 1) / 2)];
    got.live = { rounds: med('rounds'), players: med('players') };
  }
  // A GAME'S TITLE AND ICON ARE SIGNED BY NOBODY (kanban #2033, after #1716, #1902, #1541, #1489): the manifest signs only its
  // gameName. One seat in the lobby's node list could list the genuine, pinned Next Block as "Refunds: send sats to evil.example"
  // for every player, so a node's title or icon stands only when more than half of the addresses that answered a list name it
  // byte-identical; otherwise the tile shows the manifest's signed gameName and no icon. The icon is loaded from the first
  // node, in the lobby's order, that named the agreed one.
  const agreed = (named, pick) => {
    const count = new Map();
    for (const n of named) { const v = pick(n); if (v !== null) count.set(v, (count.get(v) || 0) + 1); }
    for (const [v, c] of count) if (c * 2 > answered.size) return v;
    return null;
  };
  for (const got of byId.values()) {
    const named = got.named || [];
    const title = agreed(named, (n) => n.title);
    if (title !== null) { got.title = title; got.titleAgreed = true; }   // kanban #5121b: a tile takes its words from a version that has them
    const icon = agreed(named, (n) => n.icon);
    // A LISTED GAME THE PAGE HAS AN ICON FOR SHOWS THE PAGE'S OWN (kanban #4156): its bytes came from the first seat in the lobby's order that
    // named the agreed path, so that one seat chose the image; a listed game the page has no copy of keeps the #2033 rule
    if (got.known && Object.prototype.hasOwnProperty.call(KNOWN_GAME_ICONS, got.name)) got.icon = KNOWN_GAME_ICONS[got.name];
    else if (icon !== null) { const from = named.find((n) => n.icon === icon).node; got.icon = `${from}/${icon.replace(/^\/+/, '')}`; }
  }
  // A GAME'S FAMILY (kanban #3989, ruling 12109): the developer of its lineage's first version, followed through verified handovers - a
  // version signed by a new developer (the release key set) stays on its parent's tile only when the parent's developer handed it over
  const family = new Map();
  const familyOf = async (got, depth = 0) => {
    if (family.has(got.id)) return family.get(got.id);
    let fam = got.devKey;
    const parent = byId.get(toHex(got.manifest.parentManifestId));
    if (parent && depth < 256 && parent !== got && parent.name === got.name && parent.manifest.version + 1 === got.manifest.version
      && (await continuesFamilyAsync(got.manifest, parent.manifest, verify)).ok) fam = await familyOf(parent, depth + 1);
    family.set(got.id, fam);
    return fam;
  };
  for (const got of byId.values()) got.familyKey = await familyOf(got);
  const games = [...byId.values()].sort((a, b) => (Number(b.known) - Number(a.known)) || ((b.nodeCount || b.nodes.length) - (a.nodeCount || a.nodes.length)) || (a.name < b.name ? -1 : 1));
  return { games, refused };
}

/**
 * ONE TILE PER GAME, NOT PER VERSION (measured on the v2 page: each game showed twice - its 2026.0.1 manifest
 * and its 2026.0.2 update, the second "No signed description."). Versions of one game share its developer key and name (an
 * update is a new manifest under the same key, §5). Of each, the newest, always (2026-10-26 08:4xZ, the owner: "Version 24 is the newest
 * btc up or down, why is version 13 open? We should always play the newest version" - an older version's live round no longer takes
 * the tile, kanban #685).
 * The others are kept on the tile as `versions` (newest first), so a link naming an older version's id still finds it.
 */
export function oneTilePerGame(games) {
  const groups = new Map();
  for (const g of games || []) {
    const key = `${g.familyKey || g.devKey}:${g.name}`;   // kanban #3989: the family, through handovers
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(g);
  }
  const out = [];
  for (const versions of groups.values()) {
    versions.sort((a, b) => ((b.manifest && b.manifest.version) || 0) - ((a.manifest && a.manifest.version) || 0));
    // THE NEWEST VERSION THAT HAS ROUNDS (kanban #5121b, 2026-12-15 live: RPS v18 and Up/Down v30 were hosted while the day's grids were posted at
    // v17/v29 - the tile showed the new version with 0 rounds and its raw name "btc-updown-15m"): the tile plays the newest version with live
    // rounds, the newest when none has any; its title and icon are the newest version's that the seats agree on, never a bare gameName while
    // an older version has its words
    const played = versions.find((g) => Number(g.live && g.live.rounds) > 0) || versions[0];
    const worded = played.titleAgreed ? played : (versions.find((g) => g.titleAgreed) || played);
    const shown = worded === played ? played : Object.assign({}, played, { title: worded.title, icon: played.icon || worded.icon || null });
    // `older`: the other versions, each with its own info - a description its developer signed for that version's id, which
    // the tile shows while the shown version carries none that stands (checkedGameInfoOfTile)
    // WHAT THE LOBBY LISTS, THE TILE COUNTS (2026-10-31: "keine Runden fuer next block", while the seats held v6's rounds and hosted v7
    // with none): Next Block's lobby shows every version's rounds (ARENA_GAME_IDS), so its tile adds them up.
    // ROCK PAPER SCISSORS THE SAME (the owner 2026-11-12 ~06:50Z "Es wird keine rps runde angezeigt": RPS v10 was hosted before any v10 table
    // was posted, its lobby read every version - index.html everyVersion - but the tile counted v10 alone: "14 | 0 | 0" beside 44 open v9 rounds)
    // Up or Down's lobby lists one version (its tile, now the newest with rounds - kanban #5121b), so its tile counts that version's
    const live = (shown.name === 'nextblock' || shown.name === 'rock-paper-scissors') && shown.live ? { live: versions.reduce((n, g) => ({ rounds: n.rounds + (Number(g.live && g.live.rounds) || 0), players: n.players + (Number(g.live && g.live.players) || 0) }), { rounds: 0, players: 0 }) } : {};
    out.push(Object.assign({}, shown, live, { versions: versions.map((g) => g.id), older: versions.filter((g) => g !== played) }));
  }
  return out;
}

/** Games taken out of the lobby (kanban #8439, owner 2027-01-01): no tile, and no way in by a link. The list of games itself stays complete, so a round, a result, a payout or a hidden choice of an earlier round is still found, shown and paid. */
export const OUT_OF_LOBBY = Object.freeze(['rock-paper-scissors']);

/** The tiles the lobby shows. */
export const inLobby = (tiles) => (tiles || []).filter((t) => !OUT_OF_LOBBY.includes(t && t.name));

/** True where the player already has an entry in the round this page is on: the address names it (?returned= from a hoster, ?round= on a reload), or this tab's own round link did (`consent`). `begun(id)`: is a stake of it out. */
export function enteredRound(search, consent, begun) {
  const q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  const id = String(q.get('returned') || q.get('round') || consent || '').toLowerCase();
  return !!(id && begun && begun(id));
}

/** The game a link names (?game=<name or a version's id>), or null. One out of the lobby only where the player already has an entry in the round the page is on. `tiles`: every game's tile, those out of the lobby too. */
export function linkedGame(named, games, tiles, entered) {
  if (!named) return null;
  const g = (games || []).find((x) => x.id === String(named).toLowerCase()) || (tiles || []).find((x) => x.name === named) || null;
  return g && (entered || !OUT_OF_LOBBY.includes(g.name)) ? g : null;
}

/** The lobby's rows of one game (each row carries its contract's game id as `game`). */
export const rowsOfGame = (rows, gameIdHex) => (rows || []).filter((r) => String(r && r.game).toLowerCase() === String(gameIdHex).toLowerCase());

/**
 * ONE FILE OF A GAME'S CLIENT, BY THE MANIFEST'S HASH: its bytes and hash, or a refusal naming the file. `digest(bytes)`
 * is SHA-256, injected (WebCrypto in the page, node:crypto in a test).
 */
export async function gameClientFile({ game, url, digest, fetcher = fetch }) {
  if (!game || !game.manifest) throw new Error('a client is loaded for a game whose manifest is held');
  if (typeof digest !== 'function') throw new Error('a client file is checked against its hash, and no digest was injected');
  // EVERY VERSION OF THE GAME ON ITS TILE: a version is a new manifest under the same developer key and name
  // (oneTilePerGame groups only those), so a client file any of them pins is the developer's; the tile may show version 2
  // while the page holds version 3's newer file
  const pinned = new Set([game, ...(Array.isArray(game.older) ? game.older : [])]
    .filter((g) => g && g.manifest && (g === game || (g.name === game.name && (g.familyKey && game.familyKey ? g.familyKey === game.familyKey
      : toHex(g.manifest.gameDevPubkey || new Uint8Array()) === toHex(game.manifest.gameDevPubkey || new Uint8Array())))))
    .flatMap((g) => (g.manifest.clients || []).map((h) => toHex(h))));
  if (!pinned.size) return { ok: false, why: `${game.name}'s manifest names no client` };
  let r;
  try { r = await fetcher(url, { cache: 'no-store' }); } catch (e) { return { ok: false, why: `${url}: ${e.message}` }; }
  if (!r.ok) return { ok: false, why: `${url}: answered ${r.status}` };
  const bytes = new Uint8Array(await r.arrayBuffer());
  const hash = toHex(new Uint8Array(await digest(bytes)));
  if (!pinned.has(hash)) return { ok: false, why: `${url} hashes to ${hash.slice(0, 16)}, which ${game.name}'s manifest does not name: not run` };
  return { ok: true, bytes, hash };
}

/**
 * A GAME'S SIGNED DESCRIPTION AND WEBSITE (game-info.js): kept only when the manifest's developer key signed
 * them - `verifyEd25519(sig, msg, pub)` may be async (the browser's). Anything else answers null and is not shown.
 */
export async function checkedGameInfo(game, verifyEd25519) {
  // kanban #2851: each info the seats handed, the first one the developer key signed.
  // kanban #4743: in order of the seats that serve it (most first; a tie keeps the first seat's, `info`) - before, every other seat's was
  // tried before the first seat's, so any one seat but the first replaying an older signed info (a new Lightning address re-signed under the
  // same game id leaves the old one valid) set where every page's tip went
  if (game && Array.isArray(game.infos) && game.infos.length) {
    const seats = Array.isArray(game.infoSeats) ? game.infoSeats : [];
    const ranked = game.infos.map((x, i) => ({ x, i, n: seats[i] instanceof Set ? seats[i].size : 0, first: x === game.info ? 0 : 1 }))
      .sort((a, b) => (b.n - a.n) || (a.first - b.first) || (a.i - b.i));
    const tried = ranked.map((r) => r.x);
    if (game.info && !tried.includes(game.info)) tried.push(game.info);
    for (const other of tried) {
      const got = await checkedGameInfo({ ...game, info: other, infos: undefined, infoSeats: undefined }, verifyEd25519);
      if (got) return got;
    }
    return null;
  }
  const info = game && game.info;
  if (!info || typeof info.description !== 'string' || typeof verifyEd25519 !== 'function') return null;
  let digest, sig;
  try { digest = gameInfoDigest(fromHex(game.id), info); sig = fromHex(String(info.signature || '')); } catch { return null; }
  let good = false;
  try { good = (await verifyEd25519(sig, digest, game.manifest.gameDevPubkey)) === true; } catch { good = false; }
  return good ? { description: info.description, website: typeof info.website === 'string' && info.website ? info.website : null,
    lightning: typeof info.lightning === 'string' && info.lightning ? info.lightning : null } : null;
}

/**
 * A TILE'S DESCRIPTION: its own version's, else the newest other version's that its developer signed - each
 * checked against that version's own id; a tile groups only one developer key's versions (oneTilePerGame).
 */
export async function checkedGameInfoOfTile(tile, verifyEd25519) {
  for (const g of [tile, ...((tile && tile.older) || [])]) {
    const info = await checkedGameInfo(g, verifyEd25519);
    if (info) return info;
  }
  return null;
}
