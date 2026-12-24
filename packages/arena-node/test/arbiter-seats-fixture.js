// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// The seven seats of a sevenSignerNodes round as doors an arbiter run can ask: /s<i> is node i, announced under its own node key.
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { signAddressAnnouncement } from '../../arena-protocol/src/address-announcement.js';
import { toHex } from '../../arena-protocol/src/hash.js';

/** `door(i, path)` answers [status, body, headers] for seat i's GET; null never answers. */
export async function seatDoors(w, door) {
  const secrets = [w.holder.round.identity.secret, ...w.others];
  let announcements = [];
  const server = createServer(async (req, res) => {
    const [, seat, path] = /^\/s(\d)(\/.*)$/.exec(req.url) || [];
    if (seat === undefined) { res.writeHead(404); return res.end(); }
    const said = await door(Number(seat), path, announcements);
    if (!said) return;
    res.writeHead(said[0], said[2]); res.end(said[1]);
  });
  server.keepAliveTimeout = 120000;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const bases = secrets.map((_, i) => `http://127.0.0.1:${server.address().port}/s${i}`);
  announcements = secrets.map((secret, i) => signAddressAnnouncement({ node: toHex(schnorr.getPublicKey(secret)), endpoint: bases[i], atMs: Date.now() }, (m) => schnorr.sign(m, secret)));
  return { bases, announcements, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

/** Seven doors onto the holder: each hands what the holder holds, and every door lists every seat's address. `audit` rewrites each GET /audit-run. */
export const holderDoors = (w, { audit = (body) => body } = {}) => seatDoors(w, async (_i, path, announcements) => {
  if (path === '/address-announcements') return [200, JSON.stringify({ announcements })];
  const r = await fetch(`http://127.0.0.1:${w.holder.port}${path}`);
  const body = Buffer.from(await r.arrayBuffer());
  return [r.status, path.startsWith('/audit-run') ? audit(body) : body];
});
