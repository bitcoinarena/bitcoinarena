#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The game's own Nostr relay (src/nostr-relay.js): node tools/nostr-relay.mjs <port> <db file>
import { startRelay } from '../src/nostr-relay.js';
import { readStanding } from '../src/relay-standing.js';
const [port = '29700', dbPath = 'nostr-relay.db'] = process.argv.slice(2);
// kanban #2146, #2214: ARENA_RELAY_KEEP (comma list of 64-hex node keys, the seats') - a full relay never pushes their events out for another author
const keep = String(process.env.ARENA_RELAY_KEEP || '').split(',').map((k) => k.trim()).filter(Boolean);
// kanban #2847: STANDING (src/relay-standing.js) - the identities of season accounts their round's committee threshold signed, read from the
// host's own seats (ARENA_RELAY_STANDING_SEATS, comma list of seat base URLs; ARENA_RELAY_STANDING_GAMES, comma list of game names) every 10 min
const standingSeats = String(process.env.ARENA_RELAY_STANDING_SEATS || '').split(',').map((u) => u.trim().replace(/\/+$/, '')).filter(Boolean);
const standingGames = String(process.env.ARENA_RELAY_STANDING_GAMES || 'rock-paper-scissors,nextblock,btc-updown-15m').split(',').map((g) => g.trim()).filter(Boolean);
let standing = new Set();
const refresh = async () => { if (!standingSeats.length || refresh.reading) return; refresh.reading = true; try { const s = await readStanding(standingSeats, standingGames); if (s.size || !standing.size) standing = s;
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
