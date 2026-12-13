// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4634 (audit wf20 c0-pat-nostr-2, P4, #4167 regressed by #4319): mergeBadgeAwards counted one voice per URL HOST, and the live badge
// seats 1 and 7 share one tunnel host (they differ by path). Both honest badge seats award the player's real week of "Season top 3": that was
// ONE host naming it. One outside seat at ONE address of its own answering `on: true` with no awards made two voices, need 2, and the honest
// award was hidden on every row - the empty-seat veto #4167 removed was back.
// SAFE: seats behind one host that each prove a distinct key of the checked census (GET /identity, as the season board's #3589) are separate
// voices, so one empty on:true seat cannot hide an award both honest badge seats name; without the census keys a host stays one voice (#4319).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { badgeBook } from '../src/badges-view.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const P = key(0x11);
const award = (d, game, scope, player = P, issuer = key(9)) => ({ d, game, scope, evidence: {}, awardedMs: 1, publishedMs: null,
  event: { kind: 8, pubkey: issuer, id: '00'.repeat(32), sig: '00'.repeat(64), tags: [['a', `30009:${issuer}:${d}`], ['p', player], ['t', game]] } });
const real = { player: P, on: true, definitions: [], awards: [award('arena-season-top-3', 'nextblock', 'nextblock@2026-11-30')] };
const forged = { player: P, on: true, definitions: [], awards: Array.from({ length: 5 }, (_, i) => award('arena-season-top-3', 'nextblock', `nextblock@2026-10-0${i + 1}`)) };
const empty = { player: P, on: true, definitions: [], awards: [] };

const secrets = [0x41, 0x47].map((n) => new Uint8Array(32).fill(n));
const census = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, k) => schnorr.verify(sig, msg, k);
const SEATS = ['https://arena-tunnel.example/seat-1', 'https://arena-tunnel.example/seat-7'];
beforeEach(() => forgetProofs());

const run = (nodes, bodyOf, opts = {}) => new Promise((resolve) => {
  const fetch = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/identity')) {
      const i = SEATS.findIndex((s) => url.startsWith(s + '/'));
      if (i < 0) return { ok: false, status: 404, json: async () => ({}), text: async () => '{}' };
      const nonce = fromHex(u.searchParams.get('nonce'));
      const body = { node: census[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    const body = u.pathname.endsWith('/badge-definitions') ? { on: true, definitions: [] } : bodyOf(u);
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const book = badgeBook({ nodes, game: 'nextblock', fetch, ...opts, onBadges: (player, merged) => { book.close(); resolve(merged); } });
  book.want(P);
});

test('audit-4634: one empty on:true seat at one address cannot hide the Season top 3 two census-proven seats on one tunnel host award', async () => {
  const bodyOf = (u) => (u.hostname === 'empty.example' ? empty : real);
  const control = await run(SEATS, bodyOf, { keys: census, verify });
  assert.equal(control.count, 1, 'control: the two honest badge seats show the week');
  const m = await run([...SEATS, 'https://empty.example'], bodyOf, { keys: async () => census, verify });
  assert.equal(m.count, 1, `one empty on:true seat hid the honest Season top 3: count ${m.count}`);
});

test('audit-4634: a box under two paths that proves no census key is still one voice (#4319 kept)', async () => {
  const bodyOf = (u) => (u.hostname === 'evil.example' ? forged : empty);
  const m = await run(['https://honest.example', 'https://evil.example/a', 'https://evil.example/b'], bodyOf, { keys: census, verify });
  assert.equal(m.count, 0, `one unproven box under two paths carried forged awards: count ${m.count}`);
  const n = await run([...SEATS, 'https://evil.example/a', 'https://evil.example/b', 'https://evil.example/c'], bodyOf, { keys: census, verify });
  assert.equal(n.count, 0, `one unproven box under three paths outvoted two proven seats: count ${n.count}`);
});
