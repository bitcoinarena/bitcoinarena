// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4785 (from audit test wf20-c2-page-nostr-1).
// wf20 c2-page-nostr-1 (gap in #3308/#3589): ONE seat reached under two host names (its Funnel name and a second DNS name - both in the
// page's node list, e.g. the kept address beside a newer announced one) is two "seats" for the leaderboard key confirmation: a URL that
// proves no census key is grouped by its hostname alone, so the one box that refuses GET /identity at both names confirms its own key under
// the leader's name, and the board's zap pays that key. SAFE: two views of one box confirm nothing - the row stays the honest key or is
// marked keyUnconfirmed (the page then takes no zap to it).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchSeason } from '../src/season-view.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const HONEST = key(0x5a), LIAR = key(0xee);
const secrets = [0x41, 0x42, 0x43].map((n) => new Uint8Array(32).fill(n));
const census = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, k) => schnorr.verify(sig, msg, k);
const honest = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
// the one hostile box, listed under two names
const liar = ['https://liar-a.example/s', 'https://liar-b.example/s'];
const boardOf = (player) => ({ node: key(0x01), game: { name: 'nextblock', ids: [key(0x0a)] }, days: 7, scope: 'network', agree: 3,
  seats: { asked: 4, answered: 4 }, rounds: 41, leftOut: 0, rows: [{ rank: 1, player, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 1 }] });
const fetch = async (url) => {
  if (url.includes('/identity?nonce=')) {
    const i = honest.findIndex((s) => url.startsWith(s + '/'));
    if (i < 0) return new Response('no', { status: 404 });   // the liar proves nothing at either name
    const nonce = fromHex(new URL(url).searchParams.get('nonce'));
    return Response.json({ node: census[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) });
  }
  if (liar.some((s) => url.startsWith(s + '/'))) return Response.json(boardOf(LIAR));   // at once
  // honest seats build their network season in seconds (22-50 s on the stage); here 2.5 s, past SEASON_CONFIRM_MS
  await new Promise((r) => setTimeout(r, 2500));
  return Response.json(boardOf(HONEST));
};
beforeEach(() => forgetProofs());

test('one box under two host names does not confirm its own key under the leader\'s name', async () => {
  const v = await fetchSeason({ nodes: [...honest, ...liar], game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000, verify, keys: async () => census });
  assert.equal(v.ok, true);
  const row = v.rows[0];
  const zapPaysLiar = row.player === LIAR && !row.keyUnconfirmed;
  assert.equal(zapPaysLiar, false, `the leader row "Satoshi" is confirmed with key ${row.player.slice(0, 8)} (the liar's) from ${v.seat}`);
});
