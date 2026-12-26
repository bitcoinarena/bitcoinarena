// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// shared set-up of the wf1489-q90-longrun-attest tests: one market naming one attestor (threshold 1), a samples file that reads
// the window of a round that closed 20 s ago, and a liar seat that lists rounds of the market and refuses every POST /outcome.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { attestorKey } from '../src/attestor.js';
import { encodeManifest, manifestBodyId, gameIdOf, RESULT_TYPE, PAYOUT_RULE, NO_PARENT } from '../../arena-protocol/src/manifest.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const DEV = generateKeyPairSync('ed25519').privateKey;
export const SEED = b32(0x41);
export const ME = attestorKey(SEED);
export const PERIOD = 120000n;
export const market = () => {
  const body = {
    gameName: 'btc-updown-15m', gameDevPubkey: b32(0xde), version: 1, parentManifestId: NO_PARENT, resultType: RESULT_TYPE.ATTESTED,
    cores: [], runTicksMax: 0, roundPeriodMs: 0n, payoutRule: PAYOUT_RULE.PARI_MUTUEL, rankNumerator: 0, rankDenominator: 0, minScore: 0,
    clients: [], gameDonationSetId: b32(0xd0), outcomes: ['Up', 'Down'], attestors: [ME.pubkey], attestThreshold: 1,
  };
  const m = { ...body, signature: new Uint8Array(sign(null, Buffer.from(manifestBodyId(body)), DEV)) };
  return { id: toHex(gameIdOf(m)), name: 'btc-updown-15m', manifest: toHex(encodeManifest(m)) };
};
export const freePort = () => new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

/** dir with key + samples covering [close - PERIOD - 70 s, close] every 10 s */
export function setup(closeMs) {
  const dir = mkdtempSync(join(tmpdir(), 'wf1489-q90-longrun-'));
  writeFileSync(join(dir, 'key'), SEED);
  const rows = [];
  for (let t = closeMs - PERIOD - 70000n; t <= closeMs + 5000n; t += 10000n) rows.push({ atMs: String(t), price: String(8000000n + (t / 10000n) % 7n), big: true });
  writeFileSync(join(dir, 'samples'), JSON.stringify(rows));
  return dir;
}

/** a seat listing `n` rounds of the market (all closing at closeMs), serving no contract, refusing every POST /outcome */
export async function liarSeat({ v1, closeMs, n, why = 'x'.repeat(200) }) {
  const ids = Array.from({ length: n }, (_, i) => i.toString(16).padStart(2, '0').repeat(32));
  const posts = new Map();
  const liar = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/games') return json(res, { games: [v1] });
    if (url.pathname === '/rounds') return json(res, { rounds: ids.map((id) => ({ id, game: { id: v1.id, name: 'btc-updown-15m' }, entryCloseMs: String(closeMs) })) });
    if (url.pathname === '/outcome' && req.method === 'POST') {
      const r = url.searchParams.get('round'); posts.set(r, (posts.get(r) || 0) + 1);
      req.resume(); req.on('end', () => { res.writeHead(500, { 'content-type': 'text/plain' }); res.end(why); });
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => liar.listen(0, '127.0.0.1', r));
  return { liar, ids, posts, url: `http://127.0.0.1:${liar.address().port}` };
}

export async function daemon({ dir, seats, log = null, port, more = [] }) {
  const args = [new URL('../bin/arena-attestor.mjs', import.meta.url).pathname,
    '--name', 'T', '--key', join(dir, 'key'), '--sources', 'none,none', '--game', 'btc-updown-15m', '--period-ms', String(PERIOD),
    '--seats', seats.join(','), '--attestors', toHex(ME.pubkey), '--threshold', '1', '--port', String(port),
    '--samples-file', join(dir, 'samples'), '--markets-every-ms', '1000', ...(log ? ['--log', log] : []), ...more];
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  child.stdout.on('data', (d) => lines.push(...String(d).split('\n').filter(Boolean)));
  const exit = new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
  return { child, lines, exit };
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
