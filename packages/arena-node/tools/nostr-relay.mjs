#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The game's own Nostr relay (src/nostr-relay.js): node tools/nostr-relay.mjs <port> <db file>
import { startRelay } from '../src/nostr-relay.js';
const [port = '29700', dbPath = 'nostr-relay.db'] = process.argv.slice(2);
// kanban #2146, #2214: ARENA_RELAY_KEEP (comma list of 64-hex node keys, the seats') - a full relay never pushes their events out for another author
const keep = String(process.env.ARENA_RELAY_KEEP || '').split(',').map((k) => k.trim()).filter(Boolean);
// kanban #2847: STANDING - the identities the seats' season counts (an entry whose round key is not its player, its amount settled), read from the
// host's own seats (ARENA_RELAY_STANDING_SEATS, comma list of seat base URLs; ARENA_RELAY_STANDING_GAMES, comma list of game names) every 10 min
const standingSeats = String(process.env.ARENA_RELAY_STANDING_SEATS || '').split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
const standingGames = String(process.env.ARENA_RELAY_STANDING_GAMES || 'rock-paper-scissors,nextblock,btc-updown-15m').split(',').map((g) => g.trim()).filter(Boolean);
let standing = new Set();
export async function readStanding(seats = standingSeats, games = standingGames, fetcher = fetch) {
  const got = new Set();
  // ONE SEAT ALONE ADDS A FEW (kanban #4294, audit q93-longrun-nostr-2): the union of #3866 took every entry one listed seat served, unsigned - one
  // modified seat named 400 fresh keys of its own in invented rounds and each got PoW-free, unevictable standing: 400 x 500 events filled the
  // relay's 200,000 for good and every author without standing was refused. An identity two listed seats name in the same round has standing as
  // before; of those only one seat names (a round the others did not sit on, #3866), each seat adds at most STANDING_ALONE_MOST
  const STANDING_ALONE_MOST = 64;
  const named = new Map(), alone = new Map();   // round|player -> Set of seats naming it; seat -> players it alone names, in its order
  // EACH PAGE READ UP TO A BOUND (kanban #4265, audit #4138 q92-seat-nostr-1): (await fetcher(url)).json() buffered a listed seat's whole body
  // on the relay's thread (64 MB of one page measured; hundreds in 30 s possible). As the node's peer reads (PEER_LISTING_BYTES a page,
  // SEASON_PEER_ANSWER_BYTES a seat): past 4 MB a page or 48 MB a seat the read stops and the seat is taken as not answered for the rest
  const PAGE_MOST = 4 * 1048576, SEAT_MOST = 48 * 1048576;
  const jsonUpTo = async (r, most) => {
    if ((!r.body || typeof r.body.getReader !== 'function') && typeof r.text !== 'function') return { j: await r.json(), n: 0 };   // a fetcher handing parsed JSON only
    if (!r.body || typeof r.body.getReader !== 'function') { const t = await r.text(); if (t.length > most) throw new Error('too big'); return { j: JSON.parse(t), n: t.length }; }
    const reader = r.body.getReader(), parts = []; let n = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; n += value.byteLength;
      if (n > most) { try { await reader.cancel(); } catch { /* gone */ } throw new Error('too big'); } parts.push(value); }
    const all = new Uint8Array(n); let o = 0; for (const x of parts) { all.set(x, o); o += x.byteLength; }
    return { j: JSON.parse(new TextDecoder().decode(all)), n };
  };
  // ONE SEAT'S TIME BOUNDED, SEATS IN PARALLEL (kanban #4721, audit wf20 c1-seat-nostr-1): seats were read one after another, per game, up to
  // 200 pages a seat with only a 30 s timeout a page - one modified listed seat answering valid empty pages with a `next` cursor in 29 s held
  // the read ~97 min a game (~5 h for 3 games) before any seat listed after it was asked. Each listed seat is now read in parallel under ONE
  // deadline for all its games and pages (SEAT_MS); past it the seat's read stops (what it served before counts, as for a too-big seat)
  const SEAT_MS = 240000;
  await Promise.all(seats.map(async (base) => {
    const until = Date.now() + SEAT_MS;
    for (const game of games) {
      try {
        let after = '', seatLeft = SEAT_MOST;
        for (let page = 0; page < 200; page++) {
          const left = until - Date.now();
          if (left <= 0) return;
          const r = await fetcher(`${base}/season-rounds?game=${encodeURIComponent(game)}&days=90&page=1${after ? `&after=${after}` : ''}`, { signal: AbortSignal.timeout(Math.min(30000, left)) });
          const { j, n } = await jsonUpTo(r, Math.min(PAGE_MOST, seatLeft));
          seatLeft -= n;
          // A PAID, SETTLED ENTRY ONLY (kanban #3034, audit nostr r3-2): a free round's entry reads payoutMsat '0' and an ENTRY_VOID or no-quorum
          // one a result too, so fresh identities joining free rounds got standing (unevictable keys) without staking anything. An entry counts
          // when its round is not void, it staked (stakeMsat > 0), its amount is settled and its outcome is a played one
          const staked = (v) => typeof v === 'string' && /^[0-9]{1,30}$/.test(v) && BigInt(v) > 0n;
          for (const r of j.rounds || []) { if (r.void) continue; for (const e of r.entries || []) {
            const p = String(e.player || '').toLowerCase(), k = String(e.roundKey || '').toLowerCase();
            if (/^[0-9a-f]{64}$/.test(p) && /^[0-9a-f]{64}$/.test(k) && k !== p && e.payoutMsat !== null && e.payoutMsat !== undefined && e.bot !== true
              && staked(String(e.stakeMsat)) && !/VOID|NO_QUORUM/i.test(String(e.outcome || ''))) {
              const at = `${String(r.roundId || '').toLowerCase()}|${p}`, by = named.get(at) || named.set(at, new Set()).get(at);
              by.add(base); if (by.size >= 2) got.add(p);
              const mine = alone.get(base) || alone.set(base, []).get(base); mine.push(p);
            }
          } }
          if (!j.next) break;
          after = j.next;
        }
        // EVERY LISTED SEAT (kanban #3866, audit r41-nostr-1): one seat's /season-rounds holds only the rounds of the committees it sat on,
        // so stopping at the first seat that answered left every identity staked only in another seat's rounds without standing (evictable
        // by a fresh-key flood). Standing is the union of the staked, settled identities all listed seats serve - no seat drops one alone
      } catch { /* the next game */ }
    }
  }));
  for (const list of alone.values()) {
    let n = 0;
    for (const p of new Set(list)) { if (got.has(p)) continue; if (n >= STANDING_ALONE_MOST) break; got.add(p); n++; }
  }
  return got;
}
const refresh = async () => { if (!standingSeats.length || refresh.reading) return; refresh.reading = true; try { const s = await readStanding(); if (s.size || !standing.size) standing = s;
  console.log(JSON.stringify({ at: new Date().toISOString(), step: 'standing', identities: standing.size })); } catch (e) { console.log(JSON.stringify({ step: 'standing not read', why: String(e.message).slice(0, 120) })); } finally { refresh.reading = false; } };
// kanban #4721: one standing read at a time (refresh.reading) - setInterval started a new read every 10 min while the last still ran
refresh().catch(() => {});   // not awaited: the relay serves at once, standing fills in
setInterval(() => { refresh().catch(() => {}); }, 600000).unref();
// kanban #4028: near misses are charged to the client's address. Behind a proxy (the Cloudflare tunnel) every client is the proxy's address
// unless the proxy is trusted: ARENA_RELAY_TRUST_PROXY (comma list of the proxy's own addresses, e.g. 127.0.0.1,::1) and the header it
// reports the client in, ARENA_RELAY_PROXY_HEADER (default x-forwarded-for; cf-connecting-ip behind cloudflared)
const trustProxy = String(process.env.ARENA_RELAY_TRUST_PROXY || '').split(',').map((x) => x.trim()).filter(Boolean);
const proxyHeader = String(process.env.ARENA_RELAY_PROXY_HEADER || 'x-forwarded-for').trim().toLowerCase();
const r = await startRelay({ port: Number(port), host: process.env.RELAY_HOST || '127.0.0.1', dbPath, keep, standing: () => standing, pow: process.env.ARENA_RELAY_POW !== '0', trustProxy, proxyHeader });
console.log(JSON.stringify({ at: new Date().toISOString(), step: 'up', port: r.port, db: dbPath, trustProxy, proxyHeader: trustProxy.length ? proxyHeader : null }));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await r.close(); process.exit(0); });
