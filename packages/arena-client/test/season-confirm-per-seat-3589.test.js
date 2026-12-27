// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #3589: a row's key is confirmed by seats, not URLs. Seats behind one host (/guardian-1 .. /guardian-3, as live) that each prove a key of
// the checked census confirm it; without those keys the host is one seat, and its views alone confirm nothing.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { fetchSeason, confirmRows, SEASON_CONFIRM_MS } from '../src/season-view.js';
import { identityProofDigest, forgetProofs } from '../src/seat-identity.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const key = (n) => n.toString(16).padStart(2, '0').repeat(32);
const HONEST = key(0x5a);
const secrets = [0x41, 0x42, 0x43].map((n) => new Uint8Array(32).fill(n));
const census = secrets.map((s) => toHex(schnorr.getPublicKey(s)));
const verify = (sig, msg, k) => schnorr.verify(sig, msg, k);
const seats = secrets.map((_, i) => `https://seats.example/guardian-${i + 1}`);
const board = { node: key(0x01), game: { name: 'nextblock', ids: [key(0x0a)] }, days: 7, scope: 'network', agree: 3, seats: { asked: 3, answered: 3 }, rounds: 41, leftOut: 0,
  rows: [{ rank: 1, player: HONEST, name: 'Satoshi', rounds: 40, wins: 30, netMsat: '900000', bestScore: 1 }] };
const fetch = async (url) => {
  if (url.includes('/identity?nonce=')) {
    const i = seats.findIndex((s) => url.startsWith(s + '/'));
    const nonce = fromHex(new URL(url).searchParams.get('nonce'));
    return Response.json({ node: census[i], sig: toHex(schnorr.sign(identityProofDigest(nonce), secrets[i])) });
  }
  return Response.json(board);
};
beforeEach(() => forgetProofs());

test('three seats on one host proving census keys confirm the leader\'s key', async () => {
  let asked = 0;
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000, verify, keys: async () => { asked++; return census; } });
  assert.equal(v.rows[0].player, HONEST);
  assert.equal(!!v.rows[0].keyUnconfirmed, false);
  assert.equal(asked, 1);
});

test('without the census keys one host is one seat: its views confirm nothing', async () => {
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000, verify });
  assert.equal(v.rows[0].keyUnconfirmed, true);
});

test('a seat whose views disagree confirms neither key', () => {
  const view = (seat, player) => ({ seat, rows: [{ name: 'Satoshi', player }] });
  assert.equal(confirmRows([view('a/x', HONEST), view('a/y', HONEST), view('b', HONEST)]).rows[0].keyUnconfirmed, undefined, 'per URL by default');
  const bySeat = confirmRows([view('a/x', HONEST), view('a/y', key(0xee)), view('b', HONEST)], (v) => v.seat[0]);
  assert.equal(bySeat.rows[0].keyUnconfirmed, true);
});

// Audit client round 2, finding 2 (gap in the #3308 fix): fetchSeason confirms a row's key when two ANSWERS give it under the row's name
// (confirmRows), counted per URL of the node list. game.nodes keeps every address a seat was reached at (fetchGames, #3253), so one box
// named under two paths (https://liar.example/a, /b - a link's node list, or one seat behind two addresses) is the "second seat" #3308
// waits for. The honest seats take 22-50 s to build a network season (kanban #3289) and the race waits only SEASON_CONFIRM_MS (1.5 s)
// past the first answer: the box's two instant answers confirm its own key under the leader's name, and the page's zap pays it.
// Safe behaviour: answers of one host count as one confirmation, so the row stays keyUnconfirmed (no zap) or carries the honest key.
const ATTACKER = key(0xee);
const boardOf = (player) => ({ ...board, rows: [{ ...board.rows[0], player }] });

test('two paths of one box do not confirm the key a zap to the board\'s leader pays', async (t) => {
  let honestAnswer; const slow = new Promise((r) => { honestAnswer = r; });
  const seats = ['https://liar.example/a', 'https://liar.example/b', 'https://a.example', 'https://b.example', 'https://c.example'];
  const fetch = async (url) => {
    const liar = url.startsWith('https://liar.example/');
    if (!liar) await slow;   // honest seats: a network season takes seconds to build, past the confirm window
    return new Response(JSON.stringify(boardOf(liar ? ATTACKER : HONEST)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  // as the page asks (index.html: race 8, answerMs 45000)
  const asked = fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000 });
  const turns = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
  await turns();   // the box's two answers are in
  t.mock.timers.tick(SEASON_CONFIRM_MS);   // the confirm window passes on them alone
  await turns();
  honestAnswer();
  const v = await asked;
  const top = v.ok ? v.rows.find((r) => r.name === 'Satoshi') : null;
  assert.ok(top, `no board with the leader's row came back (${v.why}): nothing was shown to be unpaid`);
  // the page's zap button (index.html onZap) pays r.player unless r.keyUnconfirmed
  const zapPays = top && !top.keyUnconfirmed ? top.player : null;
  console.log(`board from ${v.seat}; Satoshi's key ${top && top.player.slice(0, 8)}…, keyUnconfirmed ${top && !!top.keyUnconfirmed}`);
  assert.ok(zapPays === null || zapPays === HONEST,
    `a zap to "Satoshi" pays ${zapPays && zapPays.slice(0, 8)}…, the key only one box (two paths) named, while three seats name ${HONEST.slice(0, 8)}…`);
});

// The same gap with no link: a batch of ONE seat is asked with a bare ask() and its view returned whole - no confirmRows, no
// keyUnconfirmed. With race 8 a node list of 9 (or 17, ...) seats ends in such a batch: when the 8 ahead of it give no board in time
// (a network season takes 22-50 s against the 45 s limit, or they answer 503 while building), the 9th seat's unconfirmed key is the zap's.
test('the last seat of a race of eight alone does not decide the key a zap pays', async () => {
  const seats = [...Array.from({ length: 8 }, (_, i) => `https://s${i}.example`), 'https://liar.example'];
  const fetch = async (url) => {
    if (!url.startsWith('https://liar.example')) return new Response('building', { status: 503 });
    return new Response(JSON.stringify(boardOf(ATTACKER)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const v = await fetchSeason({ nodes: seats, game: 'nextblock', days: 7, fetch, race: 8, answerMs: 45000 });
  const top = v.ok ? v.rows.find((r) => r.name === 'Satoshi') : null;
  assert.ok(top, `no board with the leader's row came back (${v.why}): nothing was shown to be unpaid`);
  const zapPays = top && !top.keyUnconfirmed ? top.player : null;
  console.log(`board from ${v.seat}; Satoshi's key ${top && top.player.slice(0, 8)}…, keyUnconfirmed ${top && !!top.keyUnconfirmed}`);
  assert.equal(zapPays, null, `a zap to "Satoshi" pays ${zapPays && zapPays.slice(0, 8)}…, a key no second seat confirmed`);
});
