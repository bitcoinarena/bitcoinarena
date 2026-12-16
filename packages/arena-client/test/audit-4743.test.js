// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #4743 (audit wf20 c1-page-nostr-4, regression test): the developer tip pays the Lightning address of the FIRST developer-signed info in the seats' order
// (games.js checkedGameInfo, #2851: "each info the seats handed, the first one the developer key signed"), and a signed info carries no
// date or sequence (game-info.js digest = H(game_id || description || website || lightning)). The developer re-signs the info of the
// same game id when the tip address moves (sign-game-info.mjs: "The game id ... does not change") - but one seat keeps serving the OLD
// signed info (a replay; it stays valid for ever). checkedGameInfo tries every OTHER info before the first seat's own (`if (other ===
// game.info) continue`), so any seat but the first decides: the old address is paid by every page's "Tip the developer" (index.html
// onTip -> ARENA_ZAP.open({ address: info.lightning }) -> sendZap), whatever the first and every other seat serve.
// SAFE: one seat's replayed older signed info does not decide where the tip goes while the other seats agree on another signed info.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { checkedGameInfo, fetchGames } from '../src/games.js';
import { encodeManifest, gameIdOf } from '../../arena-protocol/src/manifest.js';
import { gameInfoDigest } from '../../arena-protocol/src/game-info.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

test('one seat replaying the developer\'s older signed info does not set the tip address (gap in #2851)', async () => {
  const devSecret = new Uint8Array(32).fill(7);
  const devPub = ed25519.getPublicKey(devSecret);
  const id = 'ab'.repeat(32);
  const signed = (lightning) => {
    const info = { description: 'A game', website: 'https://game.example', lightning };
    return { ...info, signature: toHex(ed25519.sign(gameInfoDigest(fromHex(id), info), devSecret)) };
  };
  const OLD = signed('old@lost-host.example');   // the address the developer moved away from
  const NEW = signed('tips@game.example');        // re-signed for the same game id
  // as fetchGames builds the game: `info` is the first seat's, `infos` every distinct one in the seats' order (honest, LIAR, honest)
  const game = { id, name: 'g', manifest: { gameDevPubkey: devPub }, info: NEW };
  Object.defineProperty(game, 'infos', { value: [NEW, OLD], enumerable: false });
  const served = [NEW, OLD, NEW];   // what each of the three seats serves
  const verify = async (sig, msg, pub) => { try { return ed25519.verify(sig, msg, pub); } catch { return false; } };
  const got = await checkedGameInfo(game, verify);
  assert.ok(got, 'a signed info is shown');
  assert.equal(got.lightning, NEW.lightning,
    `the tip pays ${got.lightning} - the replayed old info of 1 seat - while ${served.filter((x) => x === NEW).length} seats serve ${NEW.lightning}`);
});

test('kanban #4743: through fetchGames, the signed info most seats serve wins, counted by seat key, also against the first seat', async () => {
  const { ROCK_PAPER_SCISSORS: R } = await import('../../rock-paper-scissors/plugin/rock-paper-scissors.js');
  const devSecret = new Uint8Array(32).fill(9);
  const manifest = { ...R.manifest, gameDevPubkey: ed25519.getPublicKey(devSecret) };
  const id = toHex(gameIdOf(manifest));
  const signed = (lightning) => {
    const info = { description: 'A game', website: 'https://game.example', lightning };
    return { ...info, signature: toHex(ed25519.sign(gameInfoDigest(fromHex(id), info), devSecret)) };
  };
  const OLD = signed('old@lost-host.example');
  const NEW = signed('tips@game.example');
  const entry = (info) => ({ id, name: R.name, title: R.name, icon: null, manifest: toHex(encodeManifest(manifest)), info });
  // the liar answers FIRST and at two addresses under one node key; two honest seats serve the re-signed info
  const answers = {
    'http://liar-a': { node: 'aa'.repeat(32), games: [entry(OLD)] },
    'http://liar-b': { node: 'aa'.repeat(32), games: [entry(OLD)] },
    'http://s2': { node: 'bb'.repeat(32), games: [entry(NEW)] },
    'http://s3': { node: 'cc'.repeat(32), games: [entry(NEW)] },
  };
  const fetcher = async (url) => new Response(JSON.stringify(answers[url.replace(/\/games$/, '')]));
  const got = await fetchGames({ nodes: Object.keys(answers), fetcher, verify: async () => true, census: { entries: [] } });
  const game = got.games.find((g) => g.id === id);
  assert.ok(game, 'the game is listed');
  const verify = async (sig, msg, pub) => { try { return ed25519.verify(sig, msg, pub); } catch { return false; } };
  const info = await checkedGameInfo(game, verify);
  assert.equal(info && info.lightning, NEW.lightning, 'the info two seats serve, not the first seat\'s (one key at two addresses)');
  // a 1-1 tie keeps the first seat's
  const tie = await fetchGames({ nodes: ['http://s2', 'http://liar-a'], fetcher, verify: async () => true, census: { entries: [] } });
  assert.equal((await checkedGameInfo(tie.games.find((g) => g.id === id), verify)).lightning, NEW.lightning);
});
