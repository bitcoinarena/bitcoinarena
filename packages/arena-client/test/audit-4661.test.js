// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4661 (audit wf20 c0-pat-nostr-1, P4, bypass of #4319): mergeBadgeAwards counted one voice per URL host, and URL.host carries the
// port. One outside box listed in game.nodes under two ports (https://evil.example and https://evil.example:8443) was TWO voices next to the
// two honest badge seats behind one tunnel host (ONE voice): need 2, and the one box alone put 40 made-up "Season top 3" awards on the row.
// The same box under two host NAMES (its Funnel name and its tunnel) cannot be told apart by URL at all - only by proof.
// SAFE: an unproven URL is its host NAME's voice (no port); and once a seat of the board proves a census key, unproven URLs carry no voice
// in the agreement, so no number of extra names of one unproven box outvotes the proven badge seats.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { badgeBook, yourBadgesLine } from '../src/badges-view.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const award = (d, game, scope, player = P, issuer = key(9)) => ({ d, game, scope, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, pubkey: issuer, id: '00'.repeat(32), sig: '00'.repeat(64), tags: [['a', `30009:${issuer}:${d}`], ['p', player], ['t', game]] } });
const forged = { player: P, on: true, definitions: [],
  awards: Array.from({ length: 40 }, (_, i) => award('arena-season-top-3', 'nextblock', `nextblock@2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + i).padStart(2, '0')}`)) };
const honest = { player: P, on: true, definitions: [], awards: [] };

const secrets = [0x41, 0x47].map((n) => new Uint8Array(32).fill(n));
const census = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, k) => schnorr.verify(sig, msg, k);
const SEATS = ['https://arena-tunnel.example/seat-1', 'https://arena-tunnel.example/seat-7'];
beforeEach(() => forgetProofs());

const run = (nodes, liarHostnames, opts = {}) => new Promise((resolve) => {
  const fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/identity')) {
      const i = SEATS.findIndex((s) => url.startsWith(s + '/'));
      if (i < 0) return { ok: false, status: 404, json: async () => ({}), text: async () => '{}' };
      const nonce = fromHex(u.searchParams.get('nonce'));
      const body = { node: census[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    const liar = liarHostnames.includes(u.hostname);
    const body = u.pathname.endsWith('/badge-definitions') ? { on: true, definitions: [] } : (liar ? forged : honest);
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const book = badgeBook({ nodes, game: 'nextblock', fetch, ...opts, onBadges: (player, merged) => { book.close(); resolve(merged); } });
  book.want(P);
});

test('audit-4661: one box under two ports does not outvote the two honest badge seats behind the shared tunnel host', async () => {
  const control = await run([...SEATS, 'https://evil.example'], ['evil.example']);
  assert.equal(control.count, 0, 'control: one liar address is outvoted');
  const m = await run([...SEATS, 'https://evil.example', 'https://evil.example:8443'], ['evil.example']);
  assert.equal(m.count, 0, `one box under two ports set the player's badges: count ${m.count}, line "${yourBadgesLine(m)}"`);
});

test('audit-4661: one unproven box under several host names does not outvote two census-proven badge seats', async () => {
  const names = ['evil.example', 'evil-funnel.example', 'evil-tunnel.example'];
  for (const n of [2, 3]) {
    const m = await run([...SEATS, ...names.slice(0, n).map((h) => `https://${h}`), 'https://evil.example:8443'], names, { keys: census, verify });
    assert.equal(m.count, 0, `one unproven box under ${n} names outvoted two proven seats: count ${m.count}`);
  }
});
