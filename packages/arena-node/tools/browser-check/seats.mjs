// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// Made-up seats: each its own loopback address, all answering from one table. No chain, no money, no real node.
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lobbyListingId } from '../../../arena-protocol/src/lobby-listing.js';
import { encodeManifest } from '../../../arena-protocol/src/manifest.js';
import { toHex, fromHex, sha256 } from '../../../arena-protocol/src/hash.js';
import { identityBoundDigest, identityHostKey, identityUrlKey, identityAtDigest } from '../../../arena-protocol/src/identity-proof.js';
import { identityProofDigest } from '../../../arena-client/src/seat-identity.js';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'cache-control': 'no-store' };
export const seatKey = (i) => sha256(new TextEncoder().encode(`browser-check seat ${i}`));
export const pubOf = (secret) => schnorr.getPublicKey(secret);

const gamesOf = (world) => world.games.map((g) => ({ id: toHex(g.gameId), name: g.manifest.gameName, title: g.title || g.manifest.gameName, icon: null, attested: false,
    type: null, version: g.manifest.version, info: g.info || null, live: { rounds: world.rounds.length, players: 0 }, manifest: toHex(encodeManifest(g.manifest)) }));

/** `world` = { games, rounds: [{ id, bytes, contract, phase, joined }], answers: { path: (url, seat) => value } }; `silent` = numbers of the seats that never answer. */
export async function standUpSeats({ count = 14, world, silent = [] }) {
  const seats = [], servers = [];
  for (let i = 0; i < count; i++) {
    const secret = seatKey(i), node = toHex(pubOf(secret));
    const server = createServer(async (req, res) => {
      const u = new URL(req.url, 'http://x');
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
      if (silent.includes(i)) return;
      const chunks = []; for await (const c of req) chunks.push(c);
      const json = (v, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', ...CORS }); res.end(JSON.stringify(v)); };
      const raw = (b) => { res.writeHead(200, { 'content-type': 'application/octet-stream', ...CORS }); res.end(b); };
      if (u.pathname === '/games') return json({ node, games: gamesOf(world) });
      if (u.pathname === '/identity') {
        const nonce = u.searchParams.get('nonce'), at = identityHostKey(req.headers.host), asked = u.searchParams.get('url');
        if (!nonce) return raw(pubOf(secret));
        const n = fromHex(nonce), sign = (digest) => toHex(schnorr.sign(digest, secret)), time = Math.floor(Date.now() / 1000), key = asked && identityUrlKey(asked);
        return json({ node, nonce, sig: sign(identityProofDigest(n)), at, atSig: sign(identityBoundDigest(n, at)), ...(key ? { url: key, time, urlSig: sign(identityAtDigest(n, key, time)) } : {}) });
      }
      if (u.pathname === '/rounds') {
        const nowMs = Date.now();
        return json({ node, nowMs: String(nowMs), rounds: world.rounds.map((r) => {
          const said = { roundId: fromHex(r.id), nodePubkey: pubOf(secret), nowMs: BigInt(nowMs), phase: r.phase || 'open', assignedHere: r.contract.nodes.some((k) => toHex(k) === node), joined: r.joined || 0, playing: 0 };
          return { id: r.id, game: toHex(r.contract.gameId), phase: said.phase, assignedHere: said.assignedHere, joined: said.joined, playing: 0, free: r.contract.stakeMsat === 0n,
            seating: 'named', sig: toHex(schnorr.sign(lobbyListingId(said), secret)) }; }) });
      }
      if (u.pathname === '/round') { const r = world.rounds.find((x) => x.id === u.searchParams.get('id')); return r ? raw(r.bytes) : json({ why: 'no such round' }, 404); }
      const f = (world.answers || {})[u.pathname];
      if (f) { const v = await f({ url: u, seat: i, node, secret, method: req.method, body: Buffer.concat(chunks) });
        if (v instanceof Uint8Array) return raw(v);
        if (v && v.html) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...CORS }); return res.end(v.html); }
        if (v && v.bytes) { res.writeHead(v.status, { 'content-type': 'application/octet-stream', ...CORS }); return res.end(v.bytes); }
        return v === undefined ? json({ why: 'not known here' }, 404) : json(v); }
      json({ why: 'not known here' }, 404);
    });
    await new Promise((ok, no) => server.once('error', no).listen(0, `127.0.0.${i + 2}`, ok));
    servers.push(server); seats.push(`http://127.0.0.${i + 2}:${server.address().port}`);
  }
  return { seats, close: () => servers.forEach((s) => { s.closeAllConnections(); s.close(); }) };
}
