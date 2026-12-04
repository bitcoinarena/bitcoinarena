// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A NODE SAYS IT STANDS READY TO HOST A ROUND (kanban #3976, #3925 step 2, spec §25B.3, §25B.5, §25B.6): GET /hosting/ready?round=<id>&nonce=<n>
// answers, signed by the node key, the round id, the game id, the hash of the client it will serve, the asker's nonce and its time. The frontend
// asks rank 1 before it navigates (late more than 2 s, unsigned, another client hash or another key -> rank 2, ...); a prober times its first
// byte (at most HOSTING_TTFB_MS). The nonce is the asker's, so an answer cannot be kept and shown again.
//
//   digest = taggedHash("ARENA/v1/HostingReady", round id (32) || game id (32) || client hash (32) || nonce (32) || u64 BE time, unix seconds)
//   answer = { v: 1, node, round, game, client, nonce, time, sig }   all hex but v and time; sig BIP-340 by node over digest
//
// The numbers of the daily hosting test are code constants here (§25B.6), changed like any other (§27A). HOSTING_ATTEST, the probers' draw, the
// root and the draw filter are hosting-standing.js (#3982); the test a prober runs is arena-node hosting-test.js; /hosting/probe's bytes are
// arena-node hosting-doors.js probeChunk.
import { Writer } from './encode.js';
import { taggedHash, fromHex, toHex } from './hash.js';

export const HOSTING_READY_TAG = 'ARENA/v1/HostingReady';
/** Bytes a prober fetches from GET /hosting/probe (16 MiB). */
export const HOSTING_PROBE_BYTES = 16 * 1024 * 1024;
/** The bandwidth floor of the hosting test, Mbit/s: 16 MiB within 6.4 s. */
export const HOSTING_MIN_MBPS = 20;
/** The longest time to the first byte of /hosting/ready a prober takes. */
export const HOSTING_TTFB_MS = 1000;
/** Probers drawn per node and day, and the passes of them that give standing. */
export const HOSTING_PROBERS = 9;
export const HOSTING_PASSES = 5;
/** How far an answer's time may be from the reader's clock (a nonce is fresh, so only a clock far off is refused). */
export const HOSTING_READY_SKEW_SEC = 300;

const HOSTING_HEX32 = /^[0-9a-f]{64}$/;
const hostingHexOf = (k) => (typeof k === 'string' ? k : toHex(k)).toLowerCase();
const hostingBytes32 = (x, what) => {
  const h = hostingHexOf(x);
  if (!HOSTING_HEX32.test(h)) throw new Error(`a hosting-ready answer names a 32-byte ${what}`);
  return fromHex(h);
};

/** The 32 bytes the node signs. `time` is whole unix seconds. */
export function hostingReadyDigest({ round, game, client, nonce, time }) {
  if (!Number.isSafeInteger(time) || time < 0) throw new Error('a hosting-ready answer\'s time is whole unix seconds');
  const w = new Writer();
  w.bytes32(hostingBytes32(round, 'round id')); w.bytes32(hostingBytes32(game, 'game id')); w.bytes32(hostingBytes32(client, 'client hash')); w.bytes32(hostingBytes32(nonce, 'nonce'));
  w.u64(BigInt(time));
  return taggedHash(HOSTING_READY_TAG, w.finish());
}

/** The answer, signed: `sign(digest)` with the node key `node` (32 bytes or hex). */
export function signHostingReady({ node, round, game, client, nonce, time }, sign) {
  const a = { v: 1, node: hostingHexOf(node), round: hostingHexOf(round), game: hostingHexOf(game), client: hostingHexOf(client), nonce: hostingHexOf(nonce), time };
  if (!HOSTING_HEX32.test(a.node)) throw new Error('a hosting-ready answer is signed by a 32-byte node key');
  return { ...a, sig: toHex(sign(hostingReadyDigest(a))) };
}

/**
 * Whether `a` is the node's answer to this ask: { ok, why }. `round`, `nonce` what was asked; `node` (optional) the key expected - the verified
 * draw's, never the answer's own word; `client` (optional) the hash the handoff expects; `nowSec` the reader's clock.
 */
export function checkHostingReady(a, { round, nonce, node = null, client = null, verify, nowSec = Math.floor(Date.now() / 1000), skewSec = HOSTING_READY_SKEW_SEC }) {
  if (!a || typeof a !== 'object' || a.v !== 1) return { ok: false, why: 'not a hosting-ready answer (v 1)' };
  for (const k of ['node', 'round', 'game', 'client', 'nonce']) if (!HOSTING_HEX32.test(String(a[k] || ''))) return { ok: false, why: `no ${k}` };
  if (!/^[0-9a-f]{128}$/.test(String(a.sig || ''))) return { ok: false, why: 'no signature' };
  if (!Number.isSafeInteger(a.time) || a.time < 0) return { ok: false, why: 'no time' };
  if (a.round !== hostingHexOf(round)) return { ok: false, why: 'an answer for another round' };
  if (a.nonce !== hostingHexOf(nonce)) return { ok: false, why: 'an answer to another nonce' };
  if (node && a.node !== hostingHexOf(node)) return { ok: false, why: 'signed by another node key than the one drawn' };
  if (client && a.client !== hostingHexOf(client)) return { ok: false, why: 'ready to serve another client than the one expected' };
  if (Math.abs(a.time - nowSec) > skewSec) return { ok: false, why: 'its time is too far from this clock' };
  let good = false;
  try { good = verify(fromHex(a.sig), hostingReadyDigest(a), fromHex(a.node)) === true; } catch { good = false; }
  return good ? { ok: true, why: null } : { ok: false, why: 'the signature is not the node\'s' };
}
