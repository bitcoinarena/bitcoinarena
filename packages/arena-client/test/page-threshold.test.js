// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PAGE DEALS A STAKE AT THE ROUND'S THRESHOLD (M3.3-26, item 23 folded in).
//
// The page dealt `needed: settlementSlots` - 7 of 7 on seven signer nodes, which the
// node's door now refuses by name - and posted the handout at the default 5 on
// a 2-of-2, where only 2 signer nodes exist. The rule is one function, the one the
// door and the settle use: 2 of 2, 5 of 7.
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sharesNeededFor, stakeFor, postHandout, stakeSeenNeeded } from '../src/join.js';
import { feldmanGroup } from '../../arena-node/src/curve.js';
import { fromHex } from '../../arena-protocol/src/hash.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TRUCK_68E2_HASH } from '../../nextblock/plugin/truck-cores.js';   // the truck versions 1-4 name (kanban #523: the tree now builds a5c5766a)

const b32 = (n) => new Uint8Array(32).fill(n);
const CORE = fromHex(TRUCK_68E2_HASH);
const rand = (n) => new Uint8Array(randomBytes(n));
const signerNodesOf = (n) => Array.from({ length: n }, () => schnorr.getPublicKey(rand(32)));
const deal = (round, signerNodes, extra = {}) =>
  stakeFor(round, { signerNodes, curve: feldmanGroup, random: rand, playerPubkey: b32(5), ...extra });

test('stakeFor deals at the round\'s threshold unless told otherwise, and refuses any other', async () => {
  // ITS DEFAULT WAS A FLAT 5, whatever the round. The page and the harness now
  // pass the round's number, but a default that contradicts a 2-of-2 is the
  // same player-chosen threshold the node's door refuses, one caller away.
  const two = { id: b32(0x11), stakeMsat: 100000n, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE };
  const seven = { id: b32(0x12), stakeMsat: 100000n, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE };
  assert.equal((await deal(two, signerNodesOf(2))).handout.needed, 2);
  assert.equal((await deal(seven, signerNodesOf(7))).handout.needed, 5);
  await assert.rejects(() => deal(two, signerNodesOf(2), { needed: 5 }), /this round's stakes open at 2 of 2/);
  await assert.rejects(() => deal(seven, signerNodesOf(7), { needed: 7 }), /this round's stakes open at 5 of 7/);
  await assert.rejects(() => deal({ id: b32(0x13), stakeMsat: 100000n, gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE }, signerNodesOf(7)),
    /names no settlement slots/);
});

test('postHandout counts against the threshold the stake was dealt at, not a flat 5', async () => {
  const two = { id: b32(0x11), stakeMsat: 100000n, settlementSlots: 2, gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE };
  const stake = await deal(two, signerNodesOf(2), { needed: 2 });
  const took = async () => ({ ok: true, text: async () => '' });
  const put = await postHandout(stake, ['http://a', 'http://b'], { fetcher: took });
  assert.equal(put.needed, 2);
  assert.equal(put.ok, true, `both signer nodes of a 2-of-2 took the handout and it still says: ${put.why}`);
});

test('"committed" counts against the same rule: stakeSeenNeeded is sharesNeededFor', () => {
  for (const slots of [2, 7]) assert.equal(stakeSeenNeeded({ settlementSlots: slots }), sharesNeededFor({ settlementSlots: slots }));
  assert.throws(() => stakeSeenNeeded({ settlementSlots: 4 }), /no committee threshold for 4 slots/,
    'the client counts a stake committed on a committee the node has no threshold for');
});

test('the round\'s stakes open at 2 of 2 and 5 of 7, and nothing else is a threshold', () => {
  assert.equal(sharesNeededFor({ settlementSlots: 2 }), 2);
  assert.equal(sharesNeededFor({ settlementSlots: 7 }), 5, 'seven signer nodes are dealt all seven again');
  assert.throws(() => sharesNeededFor({ settlementSlots: 4 }), /no committee threshold for 4 slots/);
});

test('the bundle the page loads hands it that rule, and the template carries that bundle', async () => {
  // THE PAGE CALLS `ARENACLIENT.sharesNeededFor`. The bundle's namespace is a
  // hand list, and the first build left the rule off it - the page would have
  // thrown at the deal. So the built file is loaded and asked.
  const { runInThisContext } = await import('node:vm');
  const dist = new URL('../dist/arena-client.js', import.meta.url);
  const template = new URL('../../../src/arena-ui/arena-client.js', import.meta.url);
  const bundle = readFileSync(dist, 'utf8');
  assert.equal(readFileSync(template, 'utf8'), bundle, 'the WebGL template carries a different bundle from dist');
  const B = runInThisContext(`${bundle}\n;ARENACLIENT`, { filename: 'arena-client.js' });
  assert.equal(typeof B.sharesNeededFor, 'function', 'the bundle the page loads has no ARENACLIENT.sharesNeededFor');
  assert.equal(B.sharesNeededFor({ settlementSlots: 2 }), 2);
  assert.equal(B.sharesNeededFor({ settlementSlots: 7 }), 5);
});

test('the page deals and posts at that rule, not at its slot count or a default', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  assert.ok(!/needed: named\.round\.settlementSlots/.test(page), 'the page still deals every signer node a vote on its own stake');
  assert.match(page, /needed: ARENACLIENT\.sharesNeededFor\(named\.round\),/, 'the page does not deal at the round\'s threshold');
  assert.match(page, /postHandout\(stake, named\.nodes, \{ needed: ARENACLIENT\.sharesNeededFor\(named\.round\)(, out: handedOut)?(, bound: ARENACLIENT\.bindsIdentity\(named\.round\.protocolVersion\) \/\* kanban #3800 \*\/)? \}\)/,
    'the page posts the handout at a default that is not this round\'s');
});
